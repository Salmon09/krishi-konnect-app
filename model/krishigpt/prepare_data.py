"""
Step 1 — Build the KrishiGPT training data from Kisan Call Centre (KCC) farmer queries and answers.

Sources (any mix):
  --hf  Vrushali/MH                      Hugging Face dataset (Maharashtra KCC, columns QueryText / KccAns)
  --csv path/to/kcc.csv [more.csv ...]   local CSV files with the same columns (e.g. downloaded from data.gov.in)
  --extra_dir data/extra                 optional plain .txt files (crop guides etc.) added to pre-training text only

Outputs (in --out, default data/):
  pretrain.txt      one formatted Q/A example per line (+ extra text) for language-model pre-training
  sft_train.jsonl   {"crop","query","answer"} pairs for instruction tuning
  sft_val.jsonl     validation pairs
  test.jsonl        held-out pairs never seen in training (for the evaluation table)
  stats.json        what was kept and dropped, for the thesis
"""
import argparse, csv, glob, json, os, random, re, sys, unicodedata
from collections import Counter

Q_TOK, A_TOK, END_TOK = "<|q|>", "<|a|>", "<|end|>"

# Pesticides banned/restricted in India: examples recommending them are dropped from training.
BANNED = ["endosulfan", "ddt", "aldrin", "dieldrin", "chlordane", "heptachlor", "lindane", "methyl parathion",
          "monocrotophos", "phorate", "phosphamidon", "triazophos", "dichlorvos", "trichlorfon", "alachlor",
          "benomyl", "fenthion", "methyl bromide"]

# Answers that carry no agronomic content (call-centre bookkeeping).
JUNK = re.compile(
    r"^(call (was )?(dis)?connected|call transfer|transferred|test call|no response|not responding|"
    r"wrong number|blank call|farmer (did not|didn'?t) (speak|respond)|ok|na|n/a|nil|none|\.+)$", re.I)
JUNK_ANY = re.compile(r"\b(call (was )?disconnected|transferred to (level|l)\s*-?\s*(2|ii)|test call)\b", re.I)


def fmt(crop, query, answer=None):
    """The single prompt format used everywhere (training, chat, evaluation)."""
    head = f"{Q_TOK} " + (f"[{crop}] " if crop else "") + query.strip() + f" {A_TOK}"
    return head if answer is None else f"{head} {answer.strip()} {END_TOK}"


def clean_text(s):
    s = unicodedata.normalize("NFC", str(s or ""))
    s = re.sub(r"[\r\n\t]+", " ", s)
    s = re.sub(r"\s{2,}", " ", s).strip(" .,-")
    return s


def col(row, *names):
    lower = {k.lower().replace("_", "").replace(" ", ""): v for k, v in row.items()}
    for n in names:
        v = lower.get(n.lower().replace("_", "").replace(" ", ""))
        if v not in (None, ""):
            return v
    return ""


def rows_from_hf(name, split, limit):
    try:
        from datasets import load_dataset
    except ImportError:
        sys.exit("pip install datasets   (needed for --hf)")
    ds = load_dataset(name, split=split, streaming=True)
    for i, r in enumerate(ds):
        if limit and i >= limit:
            break
        yield r


def rows_from_csv(paths, limit):
    n = 0
    for p in paths:
        with open(p, newline="", encoding="utf-8", errors="replace") as f:
            for r in csv.DictReader(f):
                yield r
                n += 1
                if limit and n >= limit:
                    return


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--hf", default=None, help="Hugging Face dataset id, e.g. Vrushali/MH")
    ap.add_argument("--hf_split", default="train")
    ap.add_argument("--csv", nargs="*", default=[])
    ap.add_argument("--extra_dir", default=None)
    ap.add_argument("--out", default="data")
    ap.add_argument("--limit", type=int, default=0, help="read at most N raw rows (0 = all)")
    ap.add_argument("--min_answer_chars", type=int, default=20, help="drop very terse answers")
    ap.add_argument("--max_per_answer", type=int, default=20, help="cap identical answers (KCC repeats many)")
    ap.add_argument("--n_test", type=int, default=300)
    ap.add_argument("--val_frac", type=float, default=0.02)
    ap.add_argument("--seed", type=int, default=1337)
    a = ap.parse_args()
    if not a.hf and not a.csv:
        sys.exit("Give --hf <dataset> and/or --csv <files>")
    os.makedirs(a.out, exist_ok=True)

    raw = []
    if a.hf:
        raw += rows_from_hf(a.hf, a.hf_split, a.limit)
    if a.csv:
        raw += rows_from_csv(a.csv, a.limit)

    stats = Counter()
    seen_pairs, per_answer, pairs = set(), Counter(), []
    for r in raw:
        stats["raw"] += 1
        q = clean_text(col(r, "QueryText", "query", "question"))
        ans = clean_text(col(r, "KccAns", "answer", "response"))
        crop = clean_text(col(r, "Crop", "crop_name"))
        crop = "" if crop.lower() in ("others", "other", "na", "0", "") or re.fullmatch(r"[\d\s.]+", crop) else crop.title()
        if len(q) < 8:
            stats["drop_short_query"] += 1; continue
        if len(ans) < a.min_answer_chars or JUNK.match(ans) or JUNK_ANY.search(ans):
            stats["drop_junk_answer"] += 1; continue
        if any(re.search(rf"\b{b}\b", ans, re.I) for b in BANNED):
            stats["drop_banned_pesticide"] += 1; continue
        if len(ans) > 1200:
            ans = ans[:1200].rsplit(" ", 1)[0]
        key = (q.lower(), ans.lower())
        if key in seen_pairs:
            stats["drop_duplicate"] += 1; continue
        if per_answer[ans.lower()] >= a.max_per_answer:
            stats["drop_repeated_answer"] += 1; continue
        seen_pairs.add(key); per_answer[ans.lower()] += 1
        pairs.append({"crop": crop, "query": q, "answer": ans})
    stats["kept"] = len(pairs)
    if len(pairs) < 50:
        sys.exit(f"Only {len(pairs)} usable pairs — check the column names / source. Stats: {dict(stats)}")

    random.Random(a.seed).shuffle(pairs)
    # held-out test set: unique queries that do not appear anywhere in training
    test, used_q = [], set()
    for p in pairs:
        if len(test) >= a.n_test:
            break
        if p["query"].lower() not in used_q:
            test.append(p); used_q.add(p["query"].lower())
    rest = [p for p in pairs if p["query"].lower() not in used_q]
    n_val = max(50, int(len(rest) * a.val_frac))
    val, train = rest[:n_val], rest[n_val:]

    def dump(name, items):
        with open(os.path.join(a.out, name), "w", encoding="utf-8") as f:
            for it in items:
                f.write(json.dumps(it, ensure_ascii=False) + "\n")
    dump("sft_train.jsonl", train); dump("sft_val.jsonl", val); dump("test.jsonl", test)

    with open(os.path.join(a.out, "pretrain.txt"), "w", encoding="utf-8") as f:
        for p in train:
            f.write(fmt(p["crop"], p["query"], p["answer"]) + "\n")
        if a.extra_dir:
            for path in sorted(glob.glob(os.path.join(a.extra_dir, "*.txt"))):
                with open(path, encoding="utf-8", errors="replace") as g:
                    for line in g:
                        line = clean_text(line)
                        if len(line) > 40:
                            f.write(line + "\n"); stats["extra_lines"] += 1

    stats.update({"train": len(train), "val": len(val), "test": len(test)})
    stats["devanagari_share"] = round(sum(bool(re.search(r"[ऀ-ॿ]", p["answer"])) for p in train) / max(1, len(train)), 3)
    stats["top_crops"] = Counter(p["crop"] for p in train if p["crop"]).most_common(15)
    with open(os.path.join(a.out, "stats.json"), "w", encoding="utf-8") as f:
        json.dump(stats, f, ensure_ascii=False, indent=2)
    print(json.dumps(stats, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
