"""
Step 3 — Train KrishiGPT.

Two stages, same script:
  --mode pretrain   next-token prediction on the whole agricultural corpus (learns the language of farming)
  --mode sft        instruction tuning on question -> answer pairs; the loss is computed ONLY on answer
                    tokens, so the model learns to answer rather than to repeat questions

Examples (Kaggle T4 GPU):
  python train.py --mode pretrain --preset small --max_iters 6000
  python train.py --mode sft --init_from out/pretrain_best.pt --max_iters 2000 --lr 1e-4

Every eval is appended to out/<mode>_log.csv (step, train_loss, val_loss, val_ppl, lr) for thesis plots.
"""
import argparse, csv, json, math, os, random, time
import numpy as np
import torch

from model import KrishiGPT, KrishiGPTConfig, save_checkpoint, load_checkpoint


def get_args():
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", choices=["pretrain", "sft"], required=True)
    ap.add_argument("--data", default="data")
    ap.add_argument("--out", default="out")
    ap.add_argument("--preset", default="small", choices=["tiny", "small", "base"])
    ap.add_argument("--init_from", default=None, help="checkpoint to start from (required for sft)")
    ap.add_argument("--resume", action="store_true", help="continue the same stage from out/<mode>_last.pt")
    ap.add_argument("--batch_size", type=int, default=32)
    ap.add_argument("--grad_accum", type=int, default=2)
    ap.add_argument("--max_iters", type=int, default=6000)
    ap.add_argument("--lr", type=float, default=6e-4)
    ap.add_argument("--min_lr_ratio", type=float, default=0.1)
    ap.add_argument("--warmup", type=int, default=200)
    ap.add_argument("--weight_decay", type=float, default=0.1)
    ap.add_argument("--grad_clip", type=float, default=1.0)
    ap.add_argument("--eval_interval", type=int, default=250)
    ap.add_argument("--eval_iters", type=int, default=50)
    ap.add_argument("--dropout", type=float, default=None)
    ap.add_argument("--device", default="auto")
    ap.add_argument("--seed", type=int, default=1337)
    ap.add_argument("--compile", action="store_true", help="torch.compile (faster on recent GPUs)")
    return ap.parse_args()


class PretrainBatches:
    """Random windows from the uint16 token stream."""
    def __init__(self, data, block, bs, device):
        self.train = np.memmap(os.path.join(data, "train.bin"), dtype=np.uint16, mode="r")
        self.val = np.memmap(os.path.join(data, "val.bin"), dtype=np.uint16, mode="r")
        self.block, self.bs, self.device = block, bs, device

    def get(self, split):
        d = self.train if split == "train" else self.val
        hi = len(d) - self.block - 1
        if hi <= 0:
            raise SystemExit(f"{split}.bin has only {len(d)} tokens; need more data or a smaller block_size")
        ix = np.random.randint(0, hi, self.bs)
        x = torch.stack([torch.from_numpy(d[i:i + self.block].astype(np.int64)) for i in ix])
        y = torch.stack([torch.from_numpy(d[i + 1:i + 1 + self.block].astype(np.int64)) for i in ix])
        return x.to(self.device), y.to(self.device), None


class SFTBatches:
    """Prompt+answer sequences, padded; loss mask = 1 only on answer tokens."""
    def __init__(self, data, block, bs, device, pad_id):
        self.items = {s: torch.load(os.path.join(data, f"sft_{s}.pt")) for s in ("train", "val")}
        self.block, self.bs, self.device, self.pad = block, bs, device, pad_id

    def get(self, split):
        items = self.items[split]
        X = torch.full((self.bs, self.block), self.pad, dtype=torch.long)
        Y = torch.full((self.bs, self.block), self.pad, dtype=torch.long)
        M = torch.zeros((self.bs, self.block), dtype=torch.long)
        for b in range(self.bs):
            prompt, answer = random.choice(items)
            prompt = prompt[-(self.block // 2):]                     # keep the end of long questions
            seq = (prompt + answer)[: self.block + 1]
            x, y = seq[:-1], seq[1:]
            X[b, :len(x)] = torch.tensor(x)
            Y[b, :len(y)] = torch.tensor(y)
            start = max(0, len(prompt) - 1)                          # first target that is an answer token
            M[b, start:len(y)] = 1
        return X.to(self.device), Y.to(self.device), M.to(self.device)


def lr_at(it, a):
    if it < a.warmup:
        return a.lr * (it + 1) / a.warmup
    progress = min(1.0, (it - a.warmup) / max(1, a.max_iters - a.warmup))
    return a.lr * (a.min_lr_ratio + (1 - a.min_lr_ratio) * 0.5 * (1 + math.cos(math.pi * progress)))


def main():
    a = get_args()
    torch.manual_seed(a.seed); np.random.seed(a.seed); random.seed(a.seed)
    device = ("cuda" if torch.cuda.is_available() else "cpu") if a.device == "auto" else a.device
    os.makedirs(a.out, exist_ok=True)
    with open(os.path.join(a.data, "meta.json")) as f:
        meta = json.load(f)

    # model
    start_iter, opt_state = 0, None
    if a.resume:
        model, ck = load_checkpoint(os.path.join(a.out, f"{a.mode}_last.pt"), device)
        start_iter, opt_state = ck["step"], ck["optimizer"]
    elif a.init_from:
        model, _ = load_checkpoint(a.init_from, device)
    else:
        if a.mode == "sft":
            print("WARNING: sft without --init_from trains from random weights (pre-train first for good results)")
        cfg = KrishiGPTConfig.preset(a.preset, meta["vocab_size"])
        if a.dropout is not None:
            cfg.dropout = a.dropout
        model = KrishiGPT(cfg).to(device)
    print(f"KrishiGPT: {model.num_params() / 1e6:.2f}M parameters | device {device} | config {model.cfg}")

    batches = (PretrainBatches(a.data, model.cfg.block_size, a.batch_size, device) if a.mode == "pretrain"
               else SFTBatches(a.data, model.cfg.block_size, a.batch_size, device, meta["pad_id"]))
    opt = model.configure_optimizer(a.lr, a.weight_decay)
    if opt_state:
        opt.load_state_dict(opt_state)

    use_amp = device == "cuda"
    amp_dtype = torch.bfloat16 if use_amp and torch.cuda.is_bf16_supported() else torch.float16
    scaler = torch.amp.GradScaler("cuda", enabled=use_amp and amp_dtype == torch.float16)
    fwd = torch.compile(model) if a.compile else model

    @torch.no_grad()
    def estimate():
        model.eval()
        out = {}
        for split in ("train", "val"):
            losses = []
            for _ in range(a.eval_iters):
                x, y, m = batches.get(split)
                with torch.autocast(device_type="cuda", dtype=amp_dtype, enabled=use_amp):
                    _, loss = fwd(x, y, m)
                losses.append(loss.item())
            out[split] = float(np.mean(losses))
        model.train()
        return out

    log_path = os.path.join(a.out, f"{a.mode}_log.csv")
    new_log = not (a.resume and os.path.exists(log_path))
    logf = open(log_path, "w" if new_log else "a", newline="")
    log = csv.writer(logf)
    if new_log:
        log.writerow(["step", "train_loss", "val_loss", "val_ppl", "lr", "elapsed_s"])

    best, t0 = float("inf"), time.time()
    model.train()
    for it in range(start_iter, a.max_iters + 1):
        lr = lr_at(it, a)
        for g in opt.param_groups:
            g["lr"] = lr

        if it % a.eval_interval == 0 or it == a.max_iters:
            ev = estimate()
            ppl = math.exp(min(ev["val"], 20))
            print(f"step {it:6d} | train {ev['train']:.4f} | val {ev['val']:.4f} | ppl {ppl:8.2f} | lr {lr:.2e} | {time.time() - t0:6.0f}s")
            log.writerow([it, round(ev["train"], 5), round(ev["val"], 5), round(ppl, 3), f"{lr:.3e}", round(time.time() - t0)])
            logf.flush()
            if ev["val"] < best:
                best = ev["val"]
                save_checkpoint(os.path.join(a.out, f"{a.mode}_best.pt"), model, None, it,
                                {"val_loss": best, "mode": a.mode})
            save_checkpoint(os.path.join(a.out, f"{a.mode}_last.pt"), model, opt, it, {"mode": a.mode})
        if it == a.max_iters:
            break

        for _ in range(a.grad_accum):
            x, y, m = batches.get("train")
            with torch.autocast(device_type="cuda", dtype=amp_dtype, enabled=use_amp):
                _, loss = fwd(x, y, m)
            scaler.scale(loss / a.grad_accum).backward()
        scaler.unscale_(opt)
        torch.nn.utils.clip_grad_norm_(model.parameters(), a.grad_clip)
        scaler.step(opt); scaler.update(); opt.zero_grad(set_to_none=True)

    logf.close()
    print(f"done. best val loss {best:.4f} (perplexity {math.exp(min(best, 20)):.2f}) -> {a.out}/{a.mode}_best.pt")


if __name__ == "__main__":
    main()
