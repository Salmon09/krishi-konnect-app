"""
Step 2 — Train KrishiGPT's own tokenizer and convert the text into token ids.

Tokenizer: SentencePiece BPE trained only on our agricultural text, so frequent farming words
(crop names, pest names, Devanagari Marathi/Hindi words) become single tokens.
byte_fallback=True means any character can still be encoded (no unknown tokens).

Outputs (in --data):
  krishi_tok.model / .vocab     the tokenizer
  train.bin / val.bin           uint16 token streams for pre-training
  sft_train.pt / sft_val.pt     tokenised instruction pairs (prompt ids, answer ids) for instruction tuning
"""
import argparse, json, os
import numpy as np
import sentencepiece as spm
import torch

from prepare_data import fmt, Q_TOK, A_TOK, END_TOK


def train_tokenizer(data, vocab_size):
    prefix = os.path.join(data, "krishi_tok")
    spm.SentencePieceTrainer.train(
        input=os.path.join(data, "pretrain.txt"),
        model_prefix=prefix,
        model_type="bpe",
        vocab_size=vocab_size,
        character_coverage=0.9995,          # keep almost all Devanagari characters
        byte_fallback=True,
        user_defined_symbols=[Q_TOK, A_TOK, END_TOK],
        pad_id=0, unk_id=1, bos_id=2, eos_id=3,
        input_sentence_size=3_000_000, shuffle_input_sentence=True,
        num_threads=os.cpu_count() or 2,
        hard_vocab_limit=False,
    )
    return spm.SentencePieceProcessor(model_file=prefix + ".model")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="data")
    ap.add_argument("--vocab_size", type=int, default=16000)
    a = ap.parse_args()

    sp = train_tokenizer(a.data, a.vocab_size)
    print("tokenizer vocab:", sp.get_piece_size())

    # pre-training streams: whole pretrain.txt, split 98/2
    with open(os.path.join(a.data, "pretrain.txt"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    ids = []
    for line in lines:
        ids.extend(sp.encode(line))
        ids.append(sp.eos_id())
    arr = np.array(ids, dtype=np.uint16)
    cut = int(len(arr) * 0.98)
    arr[:cut].tofile(os.path.join(a.data, "train.bin"))
    arr[cut:].tofile(os.path.join(a.data, "val.bin"))
    print(f"pre-training tokens: {len(arr):,} (train {cut:,}, val {len(arr) - cut:,})")

    # instruction pairs: keep prompt and answer separately so the loss can be masked to the answer
    for split in ("sft_train", "sft_val"):
        items = []
        with open(os.path.join(a.data, f"{split}.jsonl"), encoding="utf-8") as f:
            for line in f:
                p = json.loads(line)
                prompt = sp.encode(fmt(p["crop"], p["query"]))
                answer = sp.encode(" " + p["answer"] + f" {END_TOK}")
                items.append((prompt, answer))
        torch.save(items, os.path.join(a.data, f"{split}.pt"))
        print(f"{split}: {len(items):,} pairs")

    meta = {"vocab_size": sp.get_piece_size(), "pad_id": sp.pad_id(), "eos_id": sp.eos_id(),
            "end_id": sp.piece_to_id(END_TOK), "tokens": int(len(arr))}
    with open(os.path.join(a.data, "meta.json"), "w") as f:
        json.dump(meta, f, indent=2)
    print(meta)


if __name__ == "__main__":
    main()
