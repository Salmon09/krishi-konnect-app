"""CPU smoke tests for the KrishiGPT transformer (tiny preset, random weights).
Run from model/krishigpt/:  pytest -q"""
import os
import sys

import pytest

torch = pytest.importorskip("torch")
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from model import KrishiGPT, KrishiGPTConfig  # noqa: E402


@pytest.fixture
def model():
    torch.manual_seed(0)
    return KrishiGPT(KrishiGPTConfig.preset("tiny", vocab_size=500))


def test_param_counts_match_readme():
    small = KrishiGPT(KrishiGPTConfig.preset("small", vocab_size=16000))
    n = sum(p.numel() for p in small.parameters())
    assert 14e6 < n < 20e6, n          # README says ~17M


def test_forward_returns_logits_and_loss(model):
    x = torch.randint(0, 500, (2, 32))
    out = model(x, x)
    logits, loss = out[0], out[1]
    assert logits.shape[-1] == 500
    assert loss.item() > 0


def test_one_training_step_reduces_loss(model):
    x = torch.randint(0, 500, (4, 32))
    opt = torch.optim.AdamW(model.parameters(), lr=1e-2)
    model.train()
    first = model(x, x)[1].item()
    for _ in range(20):
        opt.zero_grad()
        loss = model(x, x)[1]
        loss.backward()
        opt.step()
    assert loss.item() < first


def test_generate_respects_length_and_context(model):
    idx = torch.zeros((1, 5), dtype=torch.long)
    out = model.generate(idx, max_new_tokens=10)
    assert out.shape[1] <= 15
    long_prompt = torch.zeros((1, 200), dtype=torch.long)   # longer than block_size=128
    assert model.generate(long_prompt, max_new_tokens=3).shape[1] <= 203
