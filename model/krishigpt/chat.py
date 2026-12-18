"""
Step 4 — Talk to KrishiGPT.

  python chat.py --ckpt out/sft_best.pt                       # interactive
  python chat.py --ckpt out/sft_best.pt --q "soybean leaves yellow what to do" --crop Soybean
"""
import argparse, os
import sentencepiece as spm
import torch

from model import load_checkpoint
from prepare_data import fmt, END_TOK


class KrishiGPTChat:
    def __init__(self, ckpt, tokenizer, device="auto"):
        self.device = ("cuda" if torch.cuda.is_available() else "cpu") if device == "auto" else device
        self.model, _ = load_checkpoint(ckpt, self.device)
        self.model.eval()
        self.sp = spm.SentencePieceProcessor(model_file=tokenizer)
        self.stop = {self.sp.piece_to_id(END_TOK), self.sp.eos_id()}

    def answer(self, question, crop="", max_new_tokens=160, temperature=0.7, top_k=40, top_p=0.9):
        ids = self.sp.encode(fmt(crop, question))
        x = torch.tensor([ids], dtype=torch.long, device=self.device)
        out = self.model.generate(x, max_new_tokens, temperature=temperature, top_k=top_k, top_p=top_p,
                                  stop_ids=self.stop)[0].tolist()[len(ids):]
        out = [t for t in out if t not in self.stop]
        return self.sp.decode(out).strip()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ckpt", default="out/sft_best.pt")
    ap.add_argument("--tok", default="data/krishi_tok.model")
    ap.add_argument("--q", default=None)
    ap.add_argument("--crop", default="")
    ap.add_argument("--temperature", type=float, default=0.7)
    a = ap.parse_args()
    bot = KrishiGPTChat(a.ckpt, a.tok)
    if a.q:
        print(bot.answer(a.q, a.crop, temperature=a.temperature)); return
    print("KrishiGPT — type a farming question (empty line to quit). Prefix a crop like 'Tomato: ...'")
    while True:
        q = input("\nYou: ").strip()
        if not q:
            break
        crop = ""
        if ":" in q.split(" ")[0]:
            crop, q = q.split(":", 1)
        print("KrishiGPT:", bot.answer(q.strip(), crop.strip(), temperature=a.temperature))


if __name__ == "__main__":
    main()
