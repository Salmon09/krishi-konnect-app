"""
KrishiAI Virtual Agronomist (merged from the KrishiAI-Virtual-Agronomist-Portal repo).

Pipeline for one leaf photo:
  1. Pixel features: vectorised RGB->HSV, % chlorotic (yellow) and necrotic (brown) area.
  2. Grounding: crop + state profile from agronomist/knowledge.py (28 states).
  3. Gemini 2.5 Flash plays four agents (PathoVision, RegionalGrounded, BioTherapeutic,
     YieldPrognostic); each writes inside its own XML tag so the console can route the
     stream to four panels as it arrives.

Routes (mounted by main.py):
  POST /api/diagnose-agentic   multipart: crop_variety, growth_stage, geographical_state, file
  POST /api/advise             JSON text-only fallback
  GET  /api/agronomist/health
"""
from __future__ import annotations

import io
import json
import os
from typing import Optional

import numpy as np
from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import StreamingResponse
from PIL import Image
from pydantic import BaseModel

from .knowledge import INDIAN_AGRI_DATASET, INDIAN_STATES_PRODUCTION_DATABASE

router = APIRouter()

MODEL = os.getenv("AGRONOMIST_MODEL", "gemini-2.5-flash")
MAX_IMAGE_BYTES = 8 * 1024 * 1024
AGENT_TAGS = ("pathologist_agent", "soil_extension_agent", "therapeutics_agent", "prognostics_agent")

_client = None


def _gemini():
    """Create the Gemini client on first use, so the API still starts without a key."""
    global _client
    if _client is None:
        key = os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")
        if not key:
            raise HTTPException(503, "GEMINI_API_KEY is not set on the server.")
        try:
            from google import genai
        except ImportError as exc:  # pragma: no cover
            raise HTTPException(503, "google-genai is not installed on the server.") from exc
        _client = genai.Client(api_key=key)
    return _client


class TelemetryInput(BaseModel):
    crop_variety: str
    growth_stage: str
    observed_symptoms: str
    geographical_state: str = "Punjab"


def compute_hsv_matrices(image_bytes: bytes) -> dict:
    """Vectorised RGB->HSV; returns % of chlorotic and necrotic pixels plus a green index."""
    img = Image.open(io.BytesIO(image_bytes)).convert("RGB")
    img.thumbnail((400, 400))
    a = np.asarray(img, dtype=np.float32) / 255.0
    h, w, _ = a.shape
    total = h * w
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    cmax = np.maximum(np.maximum(r, g), b)
    cmin = np.minimum(np.minimum(r, g), b)
    delta = cmax - cmin
    safe = np.where(delta == 0, 1e-5, delta)

    hue = np.zeros_like(cmax)
    m = (cmax == r) & (delta > 0)
    hue[m] = 60 * (((g[m] - b[m]) / safe[m]) % 6)
    m = (cmax == g) & (delta > 0) & ~((cmax == r) & (delta > 0))
    hue[m] = 60 * (((b[m] - r[m]) / safe[m]) + 2)
    m = (cmax == b) & (delta > 0) & (cmax != r) & (cmax != g)
    hue[m] = 60 * (((r[m] - g[m]) / safe[m]) + 4)

    sat = np.where(cmax > 0, delta / np.where(cmax > 0, cmax, 1), 0)
    val = cmax

    healthy = (hue >= 70) & (hue <= 150) & (sat > 0.15) & (val > 0.15)
    chlorotic = (hue >= 30) & (hue <= 65) & (sat > 0.18) & (val > 0.15)
    necrotic = (hue >= 10) & (hue <= 28) & (sat > 0.15) & (val > 0.10)

    return {
        "processed_resolution": f"{w}x{h}",
        "total_pixels_evaluated": int(total),
        "chlorosis_ratio_percentage": round(float(chlorotic.sum() / total * 100), 2),
        "necrosis_ratio_percentage": round(float(necrotic.sum() / total * 100), 2),
        "chlorophyll_preservation_index": round(float(healthy.sum() / (chlorotic.sum() + necrotic.sum() + 1e-5)), 3),
        "average_brightness_value": round(float(val.mean()), 3),
    }


_ALIASES = {"paddy": "rice", "rice": "rice", "wheat": "wheat", "cotton": "cotton",
            "tomato": "tomato", "aloe": "aloe vera", "money": "money plant"}


def resolve_ground_truth(crop: str, state: str) -> dict:
    """Crop biology + that state's soil, season, threats and treatment limits."""
    key = crop.strip().lower()
    for word, canonical in _ALIASES.items():
        if word in key:
            key = canonical
            break
    profile = INDIAN_AGRI_DATASET.get(key)
    if not profile:
        return {"status": "unlisted_crop", "message": "Applying general baseline crop guidelines."}
    regions = profile.get("regional_profiles", {})
    matched = regions.get(state)
    if not matched:
        first = next(iter(regions), None)
        matched = regions.get(first, {}) if first else {}
        state = f"Fallback ({first or 'none'})"
    return {
        "status": "ground_truth_retrieved",
        "scientific_name": profile.get("scientific_name", "N/A"),
        "geographical_evaluation_state": state,
        "soil_profile": matched.get("typical_soil", "N/A"),
        "seasonal_microclimates": matched.get("seasonal_microclimates", "N/A"),
        "major_regional_threats": matched.get("major_diseases", []),
        "organic_remedies": matched.get("organic_protocol", "N/A"),
        "chemical_intervention_thresholds": matched.get("chemical_limit", "N/A"),
    }


AGENT_PANEL = """ROLE: You lead a panel of four agricultural expert agents diagnosing the crop problem in the leaf photo.

1. PathoVision Agent: reads lesions, veins and colour, using the precomputed pixel statistics.
2. RegionalGrounded Agent: checks the state's soil, season and known regional threats.
3. BioTherapeutic Agent: organic protocol first, then chemical options within the given limits.
   Never recommend pesticides banned in India (e.g. endosulfan, monocrotophos on vegetables, methyl parathion).
4. YieldPrognostic Agent: 14-day recovery outlook and what to watch.

Wrap each agent's part in its own tag, in this order, and use no other tags:
<pathologist_agent>...</pathologist_agent>
<soil_extension_agent>...</soil_extension_agent>
<therapeutics_agent>...</therapeutics_agent>
<prognostics_agent>...</prognostics_agent>
If the photo is not a plant, say so inside <pathologist_agent> and keep the others short.
Keep each part under 120 words. Say clearly when you are unsure and suggest a local KVK visit."""


def _stream(contents, system: str, temperature: float):
    from google.genai import types
    client = _gemini()
    cfg = types.GenerateContentConfig(system_instruction=system, temperature=temperature, max_output_tokens=1800)

    def gen():
        try:
            for chunk in client.models.generate_content_stream(model=MODEL, contents=contents, config=cfg):
                if chunk.text:
                    yield chunk.text
        except Exception as exc:  # stream already started: report inline
            yield f"\n[ORCHESTRATOR FAULT] {type(exc).__name__}: {exc}"

    return StreamingResponse(gen(), media_type="text/plain; charset=utf-8")


@router.post("/api/diagnose-agentic")
async def diagnose_agentic(
    crop_variety: str = Form(...),
    growth_stage: str = Form(...),
    geographical_state: str = Form(...),
    file: UploadFile = File(...),
    historical_logs: Optional[str] = Form(None),
):
    data = await file.read()
    if not data:
        raise HTTPException(400, "Empty image.")
    if len(data) > MAX_IMAGE_BYTES:
        raise HTTPException(413, "Image larger than 8 MB.")
    try:
        image = Image.open(io.BytesIO(data))
        image.load()
    except Exception:
        raise HTTPException(400, "That file is not a readable image.")
    _gemini()  # fail with 503 before streaming if not configured

    pixels = compute_hsv_matrices(data)
    truth = resolve_ground_truth(crop_variety, geographical_state)
    state_profile = INDIAN_STATES_PRODUCTION_DATABASE.get(geographical_state, {})
    context = (
        "FIELD DATA:\n"
        f"- Crop: {crop_variety} (scientific: {truth.get('scientific_name', 'N/A')})\n"
        f"- Growth stage: {growth_stage}\n- State: {geographical_state}\n"
        f"- State profile: {json.dumps(state_profile)}\n"
        f"- Pixel statistics: {json.dumps(pixels)}\n"
        f"- Regional guidelines: {json.dumps(truth)}\n"
        f"- Farmer's 7-day log: {historical_logs or 'not given'}"
    )
    image.thumbnail((1024, 1024))
    return _stream([image.convert("RGB"), context], AGENT_PANEL, 0.1)


@router.post("/api/advise")
async def advise(data: TelemetryInput):
    truth = resolve_ground_truth(data.crop_variety, data.geographical_state)
    state_profile = INDIAN_STATES_PRODUCTION_DATABASE.get(data.geographical_state, {})
    system = ("You are an agronomist for Indian farms. Answer in short Markdown: likely cause, "
              "organic step, chemical option within limits (never banned pesticides), when to call the KVK.")
    context = (
        f"Crop: {data.crop_variety}\nStage: {data.growth_stage}\nState: {data.geographical_state}\n"
        f"Soil: {state_profile.get('dominant_soil_chemistry', 'N/A')}\nSymptoms: {data.observed_symptoms}\n"
        f"Guidelines: {json.dumps(truth)}"
    )
    return _stream(context, system, 0.15)


@router.get("/api/agronomist/health")
def agronomist_health():
    return {
        "status": "online",
        "model": MODEL,
        "gemini_configured": bool(os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")),
        "crops": len(INDIAN_AGRI_DATASET),
        "states": len(INDIAN_STATES_PRODUCTION_DATABASE),
    }
