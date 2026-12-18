"""End-to-end test of serve.py with a tiny random-weight model and a throwaway tokenizer."""
import os
import sys

import pytest

torch = pytest.importorskip("torch")
spm = pytest.importorskip("sentencepiece")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from fastapi.testclient import TestClient  # noqa: E402

from model import KrishiGPT, KrishiGPTConfig, save_checkpoint  # noqa: E402
from prepare_data import A_TOK, END_TOK, Q_TOK  # noqa: E402


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    d = tmp_path_factory.mktemp("kg")
    corpus = d / "corpus.txt"
    corpus.write_text("\n".join(f"{Q_TOK} [Tomato] leaves yellow spots {i} {A_TOK} spray neem oil "
                                f"every ten days remove infected leaves {END_TOK}" for i in range(300)))
    spm.SentencePieceTrainer.train(input=str(corpus), model_prefix=str(d / "tok"), vocab_size=400,
                                   model_type="bpe", byte_fallback=True, hard_vocab_limit=False,
                                   user_defined_symbols=[Q_TOK, A_TOK, END_TOK],
                                   pad_id=0, unk_id=1, bos_id=2, eos_id=3)
    torch.manual_seed(0)
    model = KrishiGPT(KrishiGPTConfig.preset("tiny", vocab_size=spm.SentencePieceProcessor(model_file=str(d / "tok.model")).vocab_size()))
    save_checkpoint(str(d / "ck.pt"), model)

    os.environ.update(KRISHIGPT_CKPT=str(d / "ck.pt"), KRISHIGPT_TOK=str(d / "tok.model"),
                      KRISHIGPT_TOKEN="t0ken")
    import importlib

    import serve
    importlib.reload(serve)
    return TestClient(serve.app), serve


def test_auth_required(client):
    c, _ = client
    assert c.post("/generate", json={"question": "tomato leaves yellow"}).status_code == 401


def test_generate_returns_text(client):
    c, _ = client
    r = c.post("/generate", headers={"Authorization": "Bearer t0ken"},
               json={"question": "tomato leaves yellow", "crop": "Tomato", "max_new_tokens": 12})
    assert r.status_code == 200, r.text
    assert isinstance(r.json()["text"], str) and r.json()["model"] == "krishigpt-ck"
    assert c.get("/health").json()["loaded"] is True


def test_banned_pesticide_answers_are_withheld(client, monkeypatch):
    c, serve = client
    monkeypatch.setattr(serve.bot(), "answer", lambda *a, **k: "Spray monocrotophos 2 ml per litre")
    r = c.post("/generate", headers={"Authorization": "Bearer t0ken"}, json={"question": "bollworm?"})
    assert r.status_code == 422
