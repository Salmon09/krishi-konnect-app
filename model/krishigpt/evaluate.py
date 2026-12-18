"""
Step 5 — Evaluate KrishiGPT on the held-out test questions (never seen in training).

Metrics:
  perplexity  on the validation token stream (lower = better language model)
  ROUGE-L F1  longest-common-subsequence overlap with the expert KCC answer (word level)
  chrF        character n-gram F-score (works well for Marathi/Hindi morphology)
  keyword     share of the reference answer's key agri terms (chemicals, doses, crops) found in the output

  python evaluate.py --ckpt out/sft_best.pt --n 300
  python evaluate.py --compare gemini_answers.csv     # score another system's answers on the same questions
      (CSV columns: query, answer — e.g. answers you collected from Gemini or a fine-tuned Qwen)

Writes out/eval_<name>.csv (per question) and prints a summary row for the thesis table.
"""
import argparse, csv, json, math, os, re
from collections import Counter

import numpy as np
import torch


def tokens(s):
    return re.findall(r"[\wऀ-ॿ.%/]+", s.lower())


def rouge_l(pred, ref):
    p, r = tokens(pred), tokens(ref)
    if not p or not r:
        return 0.0
    dp = [0] * (len(r) + 1)
    for i in range(1, len(p) + 1):
        prev = 0
        for j in range(1, len(r) + 1):
            tmp = dp[j]
            dp[j] = prev + 1 if p[i - 1] == r[j - 1] else max(dp[j], dp[j - 1])
            prev = tmp
    lcs = dp[-1]
    if lcs == 0:
        return 0.0
    prec, rec = lcs / len(p), lcs / len(r)
    return 2 * prec * rec / (prec + rec)


def chrf(pred, ref, n=6, beta=2.0):
    pred, ref = re.sub(r"\s+", " ", pred.strip()), re.sub(r"\s+", " ", ref.strip())
    precs, recs = [], []
    for k in range(1, n + 1):
        pc = Counter(pred[i:i + k] for i in range(len(pred) - k + 1))
        rc = Counter(ref[i:i + k] for i in range(len(ref) - k + 1))
        if not pc or not rc:
            continue
        overlap = sum((pc & rc).values())
        precs.append(overlap / sum(pc.values())); recs.append(overlap / sum(rc.values()))
    if not precs:
        return 0.0
    P, R = np.mean(precs), np.mean(recs)
    return 0.0 if P + R == 0 else (1 + beta ** 2) * P * R / (beta ** 2 * P + R)


KEY = re.compile(r"\b(\d+(\.\d+)?\s?(ml|g|gm|kg|l|litre|liter|%)|[a-z]{5,}(zole|zeb|thrin|carb|fos|phos|mectin|cide|oxide|sulphur|sulfur))\b", re.I)


def keyword_recall(pred, ref):
    keys = {m.group(0).lower().replace(" ", "") for m in KEY.finditer(ref)}
    if not keys:
        return None
    got = pred.lower().replace(" ", "")
    return sum(k in got for k in keys) / len(keys)


def score(rows):
    r = [rouge_l(p, ref) for _, p, ref in rows]
    c = [chrf(p, ref) for _, p, ref in rows]
    k = [x for x in (keyword_recall(p, ref) for _, p, ref in rows) if x is not None]
    return {"n": len(rows), "rougeL": round(float(np.mean(r)), 4), "chrF": round(float(np.mean(c)), 4),
            "keyword_recall": round(float(np.mean(k)), 4) if k else None}


@torch.no_grad()
def perplexity(model, data_dir, device, n_batches=50, bs=16):
    val = np.memmap(os.path.join(data_dir, "val.bin"), dtype=np.uint16, mode="r")
    T = model.cfg.block_size
    if len(val) <= T + 1:
        return None
    losses = []
    for _ in range(n_batches):
        ix = np.random.randint(0, len(val) - T - 1, bs)
        x = torch.stack([torch.from_numpy(val[i:i + T].astype(np.int64)) for i in ix]).to(device)
        y = torch.stack([torch.from_numpy(val[i + 1:i + 1 + T].astype(np.int64)) for i in ix]).to(device)
        _, loss = model(x, y)
        losses.append(loss.item())
    return round(math.exp(float(np.mean(losses))), 3)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ckpt", default="out/sft_best.pt")
    ap.add_argument("--tok", default="data/krishi_tok.model")
    ap.add_argument("--data", default="data")
    ap.add_argument("--out", default="out")
    ap.add_argument("--n", type=int, default=300)
    ap.add_argument("--compare", default=None, help="CSV (query,answer) from another system to score instead")
    ap.add_argument("--name", default=None)
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)

    test = [json.loads(l) for l in open(os.path.join(a.data, "test.jsonl"), encoding="utf-8")][: a.n]
    ref_by_q = {t["query"]: t["answer"] for t in test}

    if a.compare:
        name = a.name or os.path.splitext(os.path.basename(a.compare))[0]
        rows = []
        for r in csv.DictReader(open(a.compare, encoding="utf-8")):
            if r["query"] in ref_by_q:
                rows.append((r["query"], r["answer"], ref_by_q[r["query"]]))
        summary = {"system": name, **score(rows), "perplexity": None}
    else:
        from chat import KrishiGPTChat
        name = a.name or "krishigpt"
        bot = KrishiGPTChat(a.ckpt, a.tok)
        rows = []
        for i, t in enumerate(test):
            pred = bot.answer(t["query"], t["crop"], temperature=0.0)   # greedy = reproducible
            rows.append((t["query"], pred, t["answer"]))
            if i < 3:
                print(f"\nQ: {t['query']}\nKrishiGPT: {pred}\nKCC expert: {t['answer']}")
        summary = {"system": name, **score(rows), "perplexity": perplexity(bot.model, a.data, bot.device),
                   "params_M": round(bot.model.num_params() / 1e6, 2)}

    with open(os.path.join(a.out, f"eval_{name}.csv"), "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["query", "prediction", "reference", "rougeL", "chrF"])
        for q, p, r in rows:
            w.writerow([q, p, r, round(rouge_l(p, r), 4), round(chrf(p, r), 4)])
    with open(os.path.join(a.out, f"eval_{name}.json"), "w") as f:
        json.dump(summary, f, indent=2)
    print("\nSUMMARY", json.dumps(summary))


if __name__ == "__main__":
    main()
