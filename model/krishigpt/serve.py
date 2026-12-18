"""KrishiGPT model server — the AI Advisor's first engine.

    KRISHIGPT_CKPT=out/sft_best.pt KRISHIGPT_TOK=data/krishi_tok.model uvicorn serve:app --port 7860

POST /generate  {"question": "...", "crop": "Tomato", "max_new_tokens": 160}  ->  {"text": "...", "model": "..."}
GET  /health

Set KRISHIGPT_TOKEN to require "Authorization: Bearer <token>" (use the same value in Vercel).
Answers that name a pesticide banned in India are refused (the app then falls back to a larger model).
"""
import os
import re
import time

from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

from prepare_data import BANNED

CKPT = os.getenv("KRISHIGPT_CKPT", "out/sft_best.pt")
TOK = os.getenv("KRISHIGPT_TOK", "data/krishi_tok.model")
TOKEN = os.getenv("KRISHIGPT_TOKEN", "")

app = FastAPI(title="KrishiGPT", version="1.0.0")
_bot = None


def bot():
    global _bot
    if _bot is None:
        from chat import KrishiGPTChat  # imports torch; loaded on first request
        _bot = KrishiGPTChat(CKPT, TOK, device=os.getenv("KRISHIGPT_DEVICE", "cpu"))
    return _bot


class GenerateReq(BaseModel):
    question: str = Field(min_length=2, max_length=500)
    crop: str = Field(default="", max_length=40)
    max_new_tokens: int = Field(default=160, ge=8, le=256)
    temperature: float = Field(default=0.7, gt=0, le=1.5)


def mentions_banned(text: str) -> str | None:
    return next((b for b in BANNED if re.search(rf"\b{re.escape(b)}\b", text, re.I)), None)


@app.get("/health")
def health():
    return {"status": "ok", "checkpoint": os.path.basename(CKPT), "loaded": _bot is not None}


@app.post("/generate")
def generate(req: GenerateReq, authorization: str = Header(default="")):
    if TOKEN and authorization != f"Bearer {TOKEN}":
        raise HTTPException(401, "Invalid or missing token")
    t0 = time.perf_counter()
    text = bot().answer(req.question, req.crop, max_new_tokens=req.max_new_tokens,
                        temperature=req.temperature)
    banned = mentions_banned(text)
    if banned:
        # Never pass a banned-pesticide recommendation to farmers; the caller falls back.
        raise HTTPException(422, f"Answer mentioned a banned pesticide ({banned}); withheld")
    return {"text": text, "model": "krishigpt-" + os.path.splitext(os.path.basename(CKPT))[0],
            "latency_s": round(time.perf_counter() - t0, 2)}
