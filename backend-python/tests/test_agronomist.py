"""Virtual Agronomist routes (merged dashboard). No Gemini key needed."""
import io
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import numpy as np  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from PIL import Image  # noqa: E402

import main  # noqa: E402
from agronomist import router as ag  # noqa: E402

client = TestClient(main.app)


def _png(rgb, size=(40, 40)):
    buf = io.BytesIO()
    Image.new("RGB", size, rgb).save(buf, "PNG")
    return buf.getvalue()


def test_green_leaf_is_healthy():
    f = ag.compute_hsv_matrices(_png((40, 160, 40)))
    assert f["chlorosis_ratio_percentage"] == 0 and f["necrosis_ratio_percentage"] == 0
    assert f["chlorophyll_preservation_index"] > 1000


def test_yellow_and_brown_are_detected():
    arr = np.zeros((40, 40, 3), np.uint8)
    arr[:, :20] = (220, 200, 40)   # yellow -> chlorosis
    arr[:, 20:] = (150, 70, 20)    # brown  -> necrosis
    buf = io.BytesIO(); Image.fromarray(arr).save(buf, "PNG")
    f = ag.compute_hsv_matrices(buf.getvalue())
    assert abs(f["chlorosis_ratio_percentage"] - 50) < 1
    assert abs(f["necrosis_ratio_percentage"] - 50) < 1


def test_ground_truth_lookup_and_fallback():
    t = ag.resolve_ground_truth("Paddy (Basmati)", "Punjab")
    assert t["status"] == "ground_truth_retrieved"
    assert ag.resolve_ground_truth("dragonfruit", "Punjab")["status"] == "unlisted_crop"


def test_health_reports_knowledge_size():
    r = client.get("/api/agronomist/health")
    assert r.status_code == 200 and r.json()["states"] >= 28


def test_diagnose_without_key_is_503(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("GOOGLE_API_KEY", raising=False)
    monkeypatch.setattr(ag, "_client", None)
    r = client.post("/api/diagnose-agentic",
                    data={"crop_variety": "Tomato", "growth_stage": "Vegetative", "geographical_state": "Maharashtra"},
                    files={"file": ("leaf.png", _png((40, 160, 40)), "image/png")})
    assert r.status_code == 503


def test_rejects_non_image():
    r = client.post("/api/diagnose-agentic",
                    data={"crop_variety": "Tomato", "growth_stage": "Vegetative", "geographical_state": "Maharashtra"},
                    files={"file": ("x.png", b"not an image", "image/png")})
    assert r.status_code == 400


def test_streams_agent_tags(monkeypatch):
    class _Chunk:
        def __init__(self, t): self.text = t

    class _Models:
        def generate_content_stream(self, model, contents, config):
            assert "Pixel statistics" in contents[1]
            for t in ["<pathologist_agent>Early blight</pathologist_agent>", "<prognostics_agent>ok</prognostics_agent>"]:
                yield _Chunk(t)

    class _Client:
        models = _Models()

    monkeypatch.setattr(ag, "_client", _Client())
    r = client.post("/api/diagnose-agentic",
                    data={"crop_variety": "Tomato", "growth_stage": "Fruiting", "geographical_state": "Maharashtra"},
                    files={"file": ("leaf.png", _png((40, 160, 40)), "image/png")})
    assert r.status_code == 200
    assert "<pathologist_agent>Early blight</pathologist_agent>" in r.text
