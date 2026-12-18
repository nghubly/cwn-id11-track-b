#!/usr/bin/env python3
"""train.py — phase `train` (M2) for ShopSnap · FR-14 · NFR-02 · NFR-07 · DESIGN 5.1.

LoRA on Qwen/Qwen3-VL-2B-Instruct, ONLY on the language model projections
(q_proj · k_proj · v_proj · o_proj · gate_proj · up_proj · down_proj of `language_model`);
the vision encoder and merger stay frozen, so vLLM can serve the adapter with
`--enable-lora --lora-modules trained=<adapter> --max-lora-rank <lora_rank>`.

Inputs (made by prepare_data.py / prompt.py; nothing else is read — never the hidden test set):
  <data>/train.jsonl · val.jsonl · images/       rows 1,000–8,999 / 9,000–9,999 only (guarded)
  <results>/train/split.json                    sha256 of every image is re-checked
  <results>/train/prompt.md                     the ONE system prompt (same as Baseline / web / eval)

Outputs in <results>/train/ (written WHILE training, as the phase rules require):
  train-log.csv      1 row per optimizer step   tag,ts_utc,step,epoch,train_loss,lr,gpu_mem_mb
  val-log.csv        1 row per epoch (+1 row if the time budget / --steps stops mid-epoch)
                     tag,ts_utc,epoch,step,val_loss,val_metric      (val_metric = acc_mean on validation)
  train-config.json  tag · base_model · method · seed · epochs · batch_size · learning_rate · image_size ·
                     lora_rank · gpus · selected_checkpoint (+ everything else needed to repeat the run)
  adapter/           selected checkpoint (best val_metric, tie -> lower val_loss), vLLM-loadable PEFT adapter
  weights/adapter.tar.gz   Release asset (deterministic tar) · model-card.json · curves.png
Checkpoints and per-checkpoint validation answers go to <work>/ (not part of results).

Rules enforced here:
  * SEED from env SEED (or NONCE) and tag from env HW_TAG (or STUDENT_TAG) — never hard-coded.
  * Time budget: --time-budget-min (default 50, hard max 60) counted from the moment ~/hw/PHASE was
    switched to `train` (or from process start, whichever is earlier); training stops early so that
    the last validation + saving also fit inside the budget.
  * Images are pre-processed exactly like web/lib/image.ts · run_eval.py · loadgen.py:
    long side -> image_size, keep aspect (short side = floor(x*size/long + 0.5)), bicubic, JPEG q95.
  * --steps N: stop after N optimizer steps and write everything into <work>/rehearsal-stepsN/
    (outside results/, allowed before the `train` phase) — used to rehearse loading the adapter
    in vLLM before the real run (DESIGN 5.1).

Env: SEED | NONCE · HW_TAG | STUDENT_TAG · HW_RESULTS (~/hw/results) · HW_DATA (~/hw/data/fashion)
     HW_WORK (~/hw/work/train) · IMAGE_SIZE (default 384, must equal the web's IMAGE_SIZE)

Examples:
  python3 train.py --dry-run                          # no GPU / torch: checks data + prompt + images, simulates logs
  python3 train.py --check-adapter ~/hw/results/train/adapter     # stdlib check that vLLM can load it
  python3 train.py --steps 1                          # rehearsal (setup phase) -> ~/hw/work/train/rehearsal-steps1/
  echo train > ~/hw/PHASE && python3 train.py         # real run (<= 60 min)
  python3 train.py --merge-only --adapter ~/hw/results/train/adapter --export-merged ~/hw/work/merged
"""
from __future__ import annotations

import argparse
import csv
import gzip
import io
import json
import math
import os
import random
import shutil
import struct
import sys
import tarfile
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import common as C  # noqa: E402
import prompt as P  # noqa: E402

T_PROC = time.time()
LORA_TARGETS = ("q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj")
LORA_REGEX = r".*language_model.*\.(q_proj|k_proj|v_proj|o_proj|gate_proj|up_proj|down_proj)"
HARD_LIMIT_MIN = 60.0
TRAIN_LOG_HEADER = ["tag", "ts_utc", "step", "epoch", "train_loss", "lr", "gpu_mem_mb"]
VAL_LOG_HEADER = ["tag", "ts_utc", "epoch", "step", "val_loss", "val_metric"]
IM_END = "<|im_end|>"
ASSISTANT_HEAD = "<|im_start|>assistant\n"


# ====================================================================== CLI
def budget_minutes(v: str) -> float:
    x = float(v)
    if not 1 <= x <= HARD_LIMIT_MIN:
        raise argparse.ArgumentTypeError(f"time budget must be 1–{HARD_LIMIT_MIN:g} minutes (phase `train` <= 60 min)")
    return x


def parse_args(argv=None):
    ap = argparse.ArgumentParser(
        description=f"LoRA on {C.BASE_MODEL} (language_model q/k/v/o/gate/up/down only) · SEED/tag from env · "
                    "<= 60 min · train-log.csv / val-log.csv / train-config.json / vLLM-loadable adapter",
        formatter_class=argparse.RawDescriptionHelpFormatter, epilog=__doc__.split("Examples:")[1])
    g = ap.add_argument_group("paths")
    g.add_argument("--results", type=C.expand, default=None, help="results root (default $HW_RESULTS or ~/hw/results)")
    g.add_argument("--data-dir", type=C.expand, default=None, help="prepare_data.py output (default $HW_DATA or ~/hw/data/fashion)")
    g.add_argument("--out-dir", type=C.expand, default=None,
                   help="where logs/config/adapter go (default <results>/train; with --steps: <work>/rehearsal-stepsN)")
    g.add_argument("--work-dir", type=C.expand, default=None, help="checkpoints + val answers (default $HW_WORK or ~/hw/work/train)")
    g.add_argument("--prompt", type=C.expand, default=None, help="prompt.md or system_prompt.txt (default <results>/train/prompt.md)")
    g.add_argument("--split", type=C.expand, default=None, help="split.json (default <results>/train/split.json)")
    g.add_argument("--phase-file", type=C.expand, default=C.expand("~/hw/PHASE"), help="phase file (default ~/hw/PHASE)")
    g = ap.add_argument_group("model / LoRA")
    g.add_argument("--model", default=C.BASE_MODEL, help=f"base model (default {C.BASE_MODEL})")
    g.add_argument("--image-size", type=int, default=int(os.environ.get("IMAGE_SIZE") or C.DEFAULT_IMAGE_SIZE),
                   help=f"long side in px, same value as web IMAGE_SIZE (default $IMAGE_SIZE or {C.DEFAULT_IMAGE_SIZE})")
    g.add_argument("--lora-rank", type=int, default=16, help="LoRA rank r (default 16; vLLM --max-lora-rank must be >= r)")
    g.add_argument("--lora-alpha", type=int, default=32, help="LoRA alpha (default 32)")
    g.add_argument("--lora-dropout", type=float, default=0.05, help="LoRA dropout (default 0.05)")
    g.add_argument("--attn", default="sdpa", choices=["sdpa", "eager", "flash_attention_2"], help="attention impl (default sdpa)")
    g.add_argument("--gradient-checkpointing", action="store_true", help="save memory (slower)")
    g = ap.add_argument_group("optimisation")
    g.add_argument("--epochs", type=int, default=2, help="max epochs (default 2; the time budget may stop earlier)")
    g.add_argument("--batch-size", type=int, default=8, help="micro batch per step on 1 GPU (default 8)")
    g.add_argument("--grad-accum", type=int, default=2, help="gradient accumulation (default 2 -> effective 16)")
    g.add_argument("--lr", type=float, default=2e-4, help="peak learning rate (default 2e-4)")
    g.add_argument("--warmup-steps", type=int, default=20, help="linear warm-up steps (default 20), then cosine to 10%%")
    g.add_argument("--weight-decay", type=float, default=0.0)
    g.add_argument("--max-grad-norm", type=float, default=1.0)
    g.add_argument("--num-workers", type=int, default=4, help="DataLoader workers (default 4)")
    g.add_argument("--steps", type=int, default=None,
                   help="stop after N optimizer steps (rehearsal: --steps 1 then load the adapter in vLLM)")
    g = ap.add_argument_group("time / validation")
    g.add_argument("--time-budget-min", type=budget_minutes, default=50.0,
                   help="whole run incl. last validation + save (default 50, max 60), counted from PHASE=train")
    g.add_argument("--save-reserve-min", type=float, default=3.0, help="minutes kept for saving + packaging (default 3)")
    g.add_argument("--val-reserve-min", type=float, default=6.0,
                   help="minutes assumed for one validation before the first one is measured (default 6)")
    g.add_argument("--val-limit", type=int, default=None,
                   help="validation items per evaluation (default all 1,000; rehearsal default 16)")
    g.add_argument("--val-batch-size", type=int, default=32, help="generation batch for val_metric (default 32)")
    g = ap.add_argument_group("modes")
    g.add_argument("--dry-run", action="store_true",
                   help="no GPU / torch: check data, prompt, images and the plan, then simulate the logs into a temp dir")
    g.add_argument("--dry-run-steps", type=int, default=60, help="dry-run: simulated optimizer steps (default 60)")
    g.add_argument("--dry-run-pace", type=float, default=0.0, help="dry-run: seconds between simulated steps (dashboard test)")
    g.add_argument("--check-adapter", type=C.expand, default=None, metavar="DIR",
                   help="stdlib-only check that DIR is a LoRA adapter vLLM can load (language_model only), then exit")
    g.add_argument("--merge-only", action="store_true", help="skip training; merge --adapter into the base model (fallback)")
    g.add_argument("--adapter", type=C.expand, default=None, help="adapter dir for --merge-only")
    g.add_argument("--export-merged", type=C.expand, default=None, metavar="DIR",
                   help="also save base+LoRA merged into a full model (DESIGN 5.1 fallback if vLLM cannot load the adapter)")
    g.add_argument("--allow-any-phase", action="store_true", help="do not require ~/hw/PHASE == train for a full run")
    g.add_argument("--no-verify-sha", action="store_true", help="skip re-hashing images against split.json")
    g.add_argument("--force", action="store_true", help="overwrite existing train-log.csv / val-log.csv in --out-dir")
    a = ap.parse_args(argv)
    if a.steps is not None and a.steps < 1:
        ap.error("--steps must be >= 1")
    if a.image_size < 32:
        ap.error("--image-size too small")
    if a.save_reserve_min + 1 > a.time_budget_min:
        ap.error("--save-reserve-min leaves no time for training")
    if a.merge_only and not (a.adapter and a.export_merged):
        ap.error("--merge-only needs --adapter DIR and --export-merged DIR")
    return a


# ====================================================================== small helpers (no torch)
def log(*msg) -> None:
    print(f"[train {time.strftime('%H:%M:%S')}]", *msg, flush=True)


def read_phase(phase_file: Path) -> tuple[str, float | None]:
    try:
        return phase_file.read_text(encoding="utf-8").strip(), phase_file.stat().st_mtime
    except OSError:
        return "", None


class Budget:
    """Deadline = start + budget; start = moment PHASE became `train` (if that is earlier than process start)."""

    def __init__(self, minutes: float, phase_file: Path, rehearsal: bool):
        self.minutes = minutes
        phase, mtime = read_phase(phase_file)
        self.phase = phase
        self.start = T_PROC
        self.source = "process start"
        if not rehearsal and phase == "train" and mtime is not None and mtime <= T_PROC:
            self.start = mtime
            self.source = f"{phase_file} mtime"
        self.deadline = self.start + minutes * 60

    def left(self) -> float:
        return self.deadline - time.time()

    def elapsed(self) -> float:
        return time.time() - self.start


class CsvLog:
    """Append-and-flush CSV (dashboard + recorder read it while training)."""

    def __init__(self, path: Path, header: list[str]):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.path = path
        self.f = open(path, "w", newline="", encoding="utf-8")
        self.w = csv.writer(self.f, lineterminator="\n")
        self.rows: list[list[str]] = []
        self.w.writerow(header)
        self.f.flush()

    def row(self, *vals) -> None:
        r = [str(v) for v in vals]
        self.w.writerow(r)
        self.f.flush()
        self.rows.append(r)

    def close(self) -> None:
        self.f.close()


def lr_factor(step: int, warmup: int, total: int, floor: float = 0.1) -> float:
    """step is 0-based optimizer step. Linear warm-up, then cosine from 1 down to `floor`."""
    if warmup > 0 and step < warmup:
        return (step + 1) / warmup
    if total <= warmup:
        return 1.0
    p = min(1.0, (step - warmup) / max(1, total - warmup))
    return floor + (1 - floor) * 0.5 * (1 + math.cos(math.pi * p))


def fmt_epoch(x: float) -> str:
    return str(int(round(x))) if abs(x - round(x)) < 1e-9 else f"{x:.4f}"


def target_of(rec: dict) -> str | None:
    if not all(rec.get(k) for k in C.FIELDS):
        return None
    return P.format_target(rec["category"], rec["gender"], rec["colour"], rec["description"])


def truth_of(rec: dict) -> dict:
    return {k: rec.get(k) or "" for k in C.LABEL_FIELDS}


def pick_val(items: list[dict], limit: int | None) -> list[dict]:
    """Deterministic, spread over the whole validation range (rows 9,000–9,999 only)."""
    if not limit or limit >= len(items):
        return items
    stride = len(items) / limit
    return [items[int(i * stride)] for i in range(limit)]


# ---------------------------------------------------------------------- data
def load_data(data_dir: Path, split_path: Path, verify_sha: bool) -> tuple[list[dict], list[dict], dict]:
    for p in (data_dir / "train.jsonl", data_dir / "val.jsonl", split_path):
        if not p.exists():
            raise SystemExit(f"[train] missing {p}; run prepare_data.py first")
    train = C.read_jsonl(data_dir / "train.jsonl")
    val = C.read_jsonl(data_dir / "val.jsonl")
    C.check_rows(train, C.TRAIN_FIRST, C.TRAIN_LAST, "train")
    C.check_rows(val, C.VAL_FIRST, C.VAL_LAST, "val")
    split = json.loads(split_path.read_text(encoding="utf-8"))
    for part, items in (("train", train), ("val", val)):
        want = {(d["id"], d["sha256"]) for d in split[part]}
        have = {(r["id"], r["sha256"]) for r in items}
        if want != have:
            raise SystemExit(f"[guard] {part}.jsonl does not match split.json ({len(want ^ have)} differences)")
    if {r["sha256"] for r in train} & {r["sha256"] for r in val}:
        log("warning: some images appear in both train and validation (see DATA-CARD.md)")
    for r in train + val:
        r["path"] = str(data_dir / r["file"])
    if verify_sha:
        bad = [r["id"] for r in train + val if C.sha256_file(r["path"]) != r["sha256"]]
        if bad:
            raise SystemExit(f"[guard] {len(bad)} image files differ from split.json (e.g. {bad[:5]})")
    return train, val, split


def load_prompt(path: Path) -> str:
    if not path.exists():
        raise SystemExit(f"[train] missing {path}; run prompt.py first")
    s = P.load_system_prompt(path)
    if not s.strip():
        raise SystemExit(f"[train] empty system prompt in {path}")
    return s


# ---------------------------------------------------------------------- adapter files (stdlib)
def read_safetensors_header(path: Path) -> dict:
    with open(path, "rb") as f:
        n = struct.unpack("<Q", f.read(8))[0]
        if n > 100 * 1024 * 1024:
            raise ValueError("safetensors header too large")
        return json.loads(f.read(n))


def check_adapter(adapter_dir: Path, rank: int | None = None) -> list[str]:
    """Return problems (empty = OK). vLLM needs adapter_config.json + adapter_model.safetensors whose
    tensors are LoRA A/B on language-model projections only."""
    probs: list[str] = []
    cfg_p, st_p = adapter_dir / "adapter_config.json", adapter_dir / "adapter_model.safetensors"
    if not cfg_p.exists():
        return [f"missing {cfg_p}"]
    if not st_p.exists():
        return [f"missing {st_p}"]
    cfg = json.loads(cfg_p.read_text(encoding="utf-8"))
    r = cfg.get("r")
    if rank is not None and r != rank:
        probs.append(f"r={r} != lora_rank {rank}")
    tm = cfg.get("target_modules")
    if not isinstance(tm, list) or not set(tm) <= set(LORA_TARGETS):
        probs.append(f"target_modules must be a list within {LORA_TARGETS}, got {tm!r}")
    if cfg.get("modules_to_save"):
        probs.append(f"modules_to_save must be empty, got {cfg['modules_to_save']!r}")
    if cfg.get("peft_type", "LORA") != "LORA":
        probs.append(f"peft_type {cfg.get('peft_type')!r} != LORA")
    hdr = read_safetensors_header(st_p)
    keys = [k for k in hdr if k != "__metadata__"]
    if not keys:
        probs.append("adapter has no tensors")
    found = set()
    for k in keys:
        if "language_model" not in k or "visual" in k:
            probs.append(f"tensor outside language_model: {k}")
            break
        if not (k.endswith("lora_A.weight") or k.endswith("lora_B.weight")):
            probs.append(f"unexpected tensor (only lora_A/lora_B allowed): {k}")
            break
        mod = k.rsplit(".lora_", 1)[0].rsplit(".", 1)[-1]
        if mod not in LORA_TARGETS:
            probs.append(f"LoRA on unexpected module {mod}: {k}")
            break
        found.add(mod)
        shape = hdr[k].get("shape", [])
        if r and k.endswith("lora_A.weight") and shape and shape[0] != r:
            probs.append(f"{k} shape {shape} does not match r={r}")
            break
    if keys and found != set(LORA_TARGETS):
        probs.append(f"missing LoRA modules: {sorted(set(LORA_TARGETS) - found)}")
    return probs


def patch_adapter_config(adapter_dir: Path, base_model: str) -> None:
    """PEFT stores the regex we trained with; vLLM wants a plain list. Same modules either way:
    Qwen3-VL's vision tower names its layers qkv/proj/linear_fc*, so the list hits language_model only."""
    p = adapter_dir / "adapter_config.json"
    cfg = json.loads(p.read_text(encoding="utf-8"))
    cfg["target_modules"] = list(LORA_TARGETS)
    cfg["base_model_name_or_path"] = base_model
    cfg["modules_to_save"] = None
    p.write_text(json.dumps(cfg, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def make_tar(src_dir: Path, tar_path: Path, arcname: str = "adapter") -> str:
    """Deterministic adapter.tar.gz (sorted names, mtime 0, uid/gid 0) -> sha256."""
    tar_path.parent.mkdir(parents=True, exist_ok=True)
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w", format=tarfile.PAX_FORMAT) as tf:
        for f in sorted(p for p in src_dir.rglob("*") if p.is_file()):
            ti = tarfile.TarInfo(f"{arcname}/{f.relative_to(src_dir).as_posix()}")
            ti.size, ti.mtime, ti.mode, ti.uid, ti.gid = f.stat().st_size, 0, 0o644, 0, 0
            with open(f, "rb") as fh:
                tf.addfile(ti, fh)
    tmp = tar_path.with_suffix(".tmp")
    with open(tmp, "wb") as out, gzip.GzipFile(filename="", mode="wb", fileobj=out, mtime=0) as gz:
        gz.write(raw.getvalue())
    os.replace(tmp, tar_path)
    return C.sha256_file(tar_path)


def write_fake_adapter(adapter_dir: Path, rank: int, alpha: int, base_model: str) -> None:
    """dry-run only: tiny zero-filled adapter with real key names, to exercise check/pack code."""
    adapter_dir.mkdir(parents=True, exist_ok=True)
    tensors, off = {}, 0
    for layer in range(2):
        for mod in LORA_TARGETS:
            grp = "self_attn" if mod.endswith(("q_proj", "k_proj", "v_proj", "o_proj")) else "mlp"
            base = f"base_model.model.model.language_model.layers.{layer}.{grp}.{mod}"
            for ab, shape in (("lora_A", [rank, 4]), ("lora_B", [4, rank])):
                n = shape[0] * shape[1] * 4
                tensors[f"{base}.{ab}.weight"] = {"dtype": "F32", "shape": shape, "data_offsets": [off, off + n]}
                off += n
    hdr = json.dumps({"__metadata__": {"format": "pt", "note": "DRY-RUN fake"}, **tensors}).encode()
    hdr += b" " * (-len(hdr) % 8)
    with open(adapter_dir / "adapter_model.safetensors", "wb") as f:
        f.write(struct.pack("<Q", len(hdr)) + hdr + bytes(off))
    (adapter_dir / "adapter_config.json").write_text(json.dumps({
        "peft_type": "LORA", "r": rank, "lora_alpha": alpha, "lora_dropout": 0.05, "bias": "none",
        "target_modules": LORA_REGEX, "task_type": None}, indent=2) + "\n", encoding="utf-8")
    patch_adapter_config(adapter_dir, base_model)


# ---------------------------------------------------------------------- curves.png (Pillow only)
def plot_curves(train_rows: list[list[str]], val_rows: list[list[str]], path: Path, tag: str) -> None:
    from PIL import Image, ImageDraw
    W, H, pad = 1200, 480, 56
    img = Image.new("RGB", (W, H), "white")
    d = ImageDraw.Draw(img)
    d.text((pad, 12), f"{tag} · train/val loss (left) · val acc_mean (right)", fill="black")
    tr = [(float(r[2]), float(r[4])) for r in train_rows]
    vl = [(float(r[3]), float(r[4])) for r in val_rows]
    vm = [(float(r[3]), float(r[5])) for r in val_rows]

    def panel(x0, series, ylab, fixed=None):
        x1, y0, y1 = x0 + W // 2 - pad - 24, 40, H - pad
        d.rectangle([x0, y0, x1, y1], outline="#888")
        pts = [p for s in series for p in s[0]]
        if not pts:
            d.text((x0 + 10, y0 + 10), "no data", fill="#888")
            return
        xmax = max(p[0] for p in pts) or 1
        lo, hi = fixed or (min(p[1] for p in pts), max(p[1] for p in pts))
        if hi - lo < 1e-9:
            lo, hi = lo - 1, hi + 1
        sx = lambda x: x0 + (x1 - x0) * x / xmax  # noqa: E731
        sy = lambda y: y1 - (y1 - y0) * (y - lo) / (hi - lo)  # noqa: E731
        for i in range(5):
            yv = lo + (hi - lo) * i / 4
            d.line([x0, sy(yv), x1, sy(yv)], fill="#eee")
            d.text((x0 - 50, sy(yv) - 6), f"{yv:.3g}", fill="#444")
        d.text((x1 - 60, y1 + 8), f"step {xmax:g}", fill="#444")
        d.text((x0, y1 + 8), ylab, fill="#444")
        for pts_, color, dots in series:
            xy = [(sx(x), sy(y)) for x, y in pts_]
            if len(xy) > 1:
                d.line(xy, fill=color, width=2)
            if dots or len(xy) == 1:
                for x, y in xy:
                    d.ellipse([x - 4, y - 4, x + 4, y + 4], fill=color)

    panel(pad, [(tr, "#1f77b4", False), (vl, "#ff7f0e", True)], "train_loss (blue) · val_loss (orange)")
    panel(W // 2 + pad, [(vm, "#2ca02c", True)], "val_metric = acc_mean (%)",
          fixed=(0, 100) if vm else None)
    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path, format="PNG", optimize=True)


# ---------------------------------------------------------------------- config / card
def base_config(a, seed: int, tag: str, n_train: int, n_val_used: int, plan: dict, budget: Budget,
                sys_prompt_path: Path, split_path: Path, rehearsal: bool) -> dict:
    return {
        "tag": tag, "base_model": a.model, "method": "lora", "seed": seed,
        "epochs": a.epochs, "batch_size": a.batch_size * a.grad_accum, "learning_rate": a.lr,
        "image_size": a.image_size, "lora_rank": a.lora_rank, "gpus": 1, "selected_checkpoint": None,
        "micro_batch_size": a.batch_size, "grad_accum": a.grad_accum,
        "lora_alpha": a.lora_alpha, "lora_dropout": a.lora_dropout,
        "lora_target_modules": list(LORA_TARGETS), "lora_target_regex": LORA_REGEX,
        "lora_scope": "language_model only (vision encoder + merger frozen)",
        "lr_schedule": f"linear warm-up {a.warmup_steps} steps, cosine to 10%",
        "weight_decay": a.weight_decay, "max_grad_norm": a.max_grad_norm, "precision": "bf16 autocast, LoRA fp32",
        "image_preprocess": "long side -> image_size, keep aspect, short = floor(x*size/long+0.5), bicubic, "
                            f"JPEG q{C.JPEG_QUALITY} (== web/lib/image.ts · run_eval.py · loadgen.py)",
        "max_tokens": C.MAX_TOKENS, "temperature": 0, "user_text": C.USER_TEXT,
        "data": {"dataset": C.DATASET_ID, "train_rows": f"{C.TRAIN_FIRST}-{C.TRAIN_LAST}",
                 "val_rows": f"{C.VAL_FIRST}-{C.VAL_LAST}", "train_items_used": n_train,
                 "val_items_per_eval": n_val_used, "split_sha256": C.sha256_file(split_path)},
        "prompt_file": str(sys_prompt_path), "prompt_sha256": C.sha256_file(sys_prompt_path),
        "val_metric": "acc_mean (validation rows 9,000-9,999 only)",
        "checkpoint_selection": "highest val_metric on validation, tie -> lower val_loss",
        "plan": plan, "time_budget_min": a.time_budget_min, "budget_start_utc": C.iso_from_epoch(budget.start),
        "budget_start_source": budget.source, "rehearsal": rehearsal,
        "started_utc": C.iso_from_epoch(T_PROC), "status": "running",
    }


def finish(out_dir: Path, cfg: dict, train_log: CsvLog, val_log: CsvLog, best: dict | None,
           adapter_src: Path | None, budget: Budget, extra: dict) -> dict:
    cfg.update(extra)
    adapter_dir = out_dir / "adapter"
    tar_info = None
    if best and adapter_src:
        if adapter_dir.exists():
            shutil.rmtree(adapter_dir)
        shutil.copytree(adapter_src, adapter_dir)
        probs = check_adapter(adapter_dir, cfg["lora_rank"])
        if probs:
            log("ADAPTER CHECK FAILED:", *probs)
        sha = make_tar(adapter_dir, out_dir / "weights" / "adapter.tar.gz")
        tar_info = {"name": "adapter.tar.gz", "sha256": sha, "bytes": (out_dir / "weights" / "adapter.tar.gz").stat().st_size}
        cfg["selected_checkpoint"] = best["name"]
        cfg["selected"] = {k: best[k] for k in ("name", "step", "epoch", "val_metric", "val_loss")}
        cfg["adapter_check"] = probs or "ok"
    cfg["finished_utc"] = C.utc_now_iso()
    cfg["train_seconds"] = round(time.time() - budget.start, 1)
    cfg["status"] = "done"
    C.write_json(out_dir / "train-config.json", cfg)
    try:
        plot_curves(train_log.rows, val_log.rows, out_dir / "curves.png", cfg["tag"])
    except Exception as e:  # noqa: BLE001 - curves are a convenience
        log(f"warning: curves.png not written ({type(e).__name__}: {e})")
    card = {"tag": cfg["tag"], "base_model": cfg["base_model"], "train_seconds": cfg["train_seconds"],
            "best_epoch": best["epoch"] if best else None, "best_step": best["step"] if best else None,
            "val_metric": round(best["val_metric"], 2) if best else None, "files": [tar_info] if tar_info else []}
    C.write_json(out_dir / "model-card.json", card)
    train_log.close()
    val_log.close()
    return card


def open_logs(out_dir: Path, force: bool) -> tuple[CsvLog, CsvLog]:
    for name in ("train-log.csv", "val-log.csv"):
        p = out_dir / name
        if p.exists() and p.stat().st_size > 0 and not force:
            raise SystemExit(f"[train] {p} already exists; a second run would mix logs (use --force or another --out-dir)")
    return CsvLog(out_dir / "train-log.csv", TRAIN_LOG_HEADER), CsvLog(out_dir / "val-log.csv", VAL_LOG_HEADER)


def serve_hint(out_dir: Path, rank: int, model: str) -> str:
    ad = out_dir / "adapter"
    return (f"  vllm serve {model} --port 8001 --enable-lora --lora-modules trained={ad} --max-lora-rank {rank}\n"
            f"  curl -s 127.0.0.1:8001/v1/models | grep -q '\"trained\"' && echo LORA-LOADED\n"
            f"  # ai/serve/cluster.sh: ADAPTER_DIR={ad} TRAIN_CONFIG={out_dir / 'train-config.json'}")


# ====================================================================== dry-run
def dry_run(a) -> int:
    seed, tag, warns = C.resolve_seed_tag(dry_run=True)
    for w in warns:
        log("warning:", w)
    root = Path(tempfile.gettempdir()) / "shopsnap-prepare-dryrun"
    results = a.results or C.default_results()
    data_dir = a.data_dir or C.default_data_dir()
    if not (data_dir / "train.jsonl").exists() or not ((a.split or results / "train" / "split.json").exists()):
        results, data_dir = a.results or root / "results", a.data_dir or root / "data"
        if not (data_dir / "train.jsonl").exists():
            log("no prepared data found -> running prepare_data.py --dry-run (synthetic rows)")
            import prepare_data
            if prepare_data.main(["--dry-run", "--results", str(results), "--data-dir", str(data_dir)]) != 0:
                return 1
    split_path = a.split or results / "train" / "split.json"
    prompt_path = a.prompt or results / "train" / "prompt.md"
    if not prompt_path.exists():
        labels_p = results / "train" / "labels.json"
        sysmsg = P.build_system_prompt(json.loads(labels_p.read_text(encoding="utf-8")))
        prompt_path = Path(tempfile.gettempdir()) / "shopsnap-train-dryrun" / "system_prompt.txt"
        prompt_path.parent.mkdir(parents=True, exist_ok=True)
        prompt_path.write_text(sysmsg, encoding="utf-8")
        log(f"no prompt.md -> built from {labels_p} into {prompt_path}")
    system = load_prompt(prompt_path)
    train, val, _ = load_data(data_dir, split_path, not a.no_verify_sha)
    usable = [r for r in train if target_of(r)]
    log(f"data OK: train {len(train)} (usable {len(usable)}, skipped {len(train) - len(usable)}) · val {len(val)} "
        f"· rows {C.TRAIN_FIRST}-{C.TRAIN_LAST} / {C.VAL_FIRST}-{C.VAL_LAST} · sha256 {'skipped' if a.no_verify_sha else 'verified'}")

    # image pre-processing identical to lib/image.ts
    for w, h in ((60, 80), (49, 80)):
        log(f"resize {w}x{h} -> {'x'.join(map(str, C.resized_dims(w, h, a.image_size)))} (image_size {a.image_size})")
    seen = set()
    for r in train + val:
        if (r["width"], r["height"]) in seen:
            continue
        seen.add((r["width"], r["height"]))
        img = C.prepare_image(r["path"], a.image_size)
        assert img.size == C.resized_dims(r["width"], r["height"], a.image_size), "resize mismatch"
        log(f"  {r['file']}: {r['width']}x{r['height']} -> {img.size[0]}x{img.size[1]} JPEG q{C.JPEG_QUALITY}")
    msgs = P.build_messages(system)
    log(f"messages: system {len(system)} chars · user {[c.get('type') for c in msgs[1]['content']]} {C.USER_TEXT!r}")
    log(f"target example: {target_of(usable[0])}")

    # plan for the REAL data size
    spe = math.ceil(C.TRAIN_COUNT / (a.batch_size * a.grad_accum))
    total = spe * a.epochs if a.steps is None else min(a.steps, spe * a.epochs)
    budget = Budget(a.time_budget_min, a.phase_file, rehearsal=a.steps is not None)
    plan = {"steps_per_epoch": spe, "planned_steps": total, "effective_batch": a.batch_size * a.grad_accum}
    capped = f" (capped to {total} by --steps)" if total < spe * a.epochs else ""
    log(f"plan (8,000 rows): {spe} optimizer steps/epoch x {a.epochs} = {spe * a.epochs} steps{capped} · lr {a.lr:g} warm-up "
        f"{a.warmup_steps} · LoRA r={a.lora_rank} alpha={a.lora_alpha} on {','.join(LORA_TARGETS)} of language_model")
    log(f"budget {a.time_budget_min:g} min (max {HARD_LIMIT_MIN:g}) from {budget.source}; "
        f"phase file {a.phase_file} = {budget.phase or '(none)'}; stop when left < save {a.save_reserve_min:g} + val est")

    # simulate the logs with the same writers as the real run
    out_dir = a.out_dir or Path(tempfile.gettempdir()) / "shopsnap-train-dryrun" / "results" / "train"
    work = a.work_dir or Path(tempfile.gettempdir()) / "shopsnap-train-dryrun" / "work"
    out_dir.mkdir(parents=True, exist_ok=True)
    tl, vl = open_logs(out_dir, force=True)
    cfg = base_config(a, seed, tag, len(usable), len(pick_val(val, a.val_limit)), plan, budget, prompt_path,
                      split_path, a.steps is not None)
    cfg["dry_run"] = True
    C.write_json(out_dir / "train-config.json", cfg)
    sim_total = min(total, a.dry_run_steps)
    sim_spe = max(1, math.ceil(sim_total / a.epochs))
    rnd = random.Random(seed)
    best = None
    for step in range(1, sim_total + 1):
        lr = a.lr * lr_factor(step - 1, a.warmup_steps, sim_total)
        loss = 0.35 + 2.2 * math.exp(-step / (sim_total / 4 + 1)) + rnd.uniform(-0.04, 0.04)
        tl.row(tag, C.utc_now_iso(), step, fmt_epoch(step / sim_spe), f"{loss:.4f}", f"{lr:.3e}", 0)
        if step % sim_spe == 0 or step == sim_total:
            ep = step / sim_spe
            vloss, vmet = loss + 0.05, min(95.0, 40 + 30 * (1 - math.exp(-step / (sim_total / 3 + 1))))
            vl.row(tag, C.utc_now_iso(), fmt_epoch(ep), step, f"{vloss:.4f}", f"{vmet:.2f}")
            cand = {"name": f"step-{step:05d}", "step": step, "epoch": round(ep, 4), "val_metric": round(vmet, 2),
                    "val_loss": round(vloss, 4)}
            if best is None or (vmet, -vloss) > (best["val_metric"], -best["val_loss"]):
                best = cand
                write_fake_adapter(work / "checkpoints" / cand["name"], a.lora_rank, a.lora_alpha, a.model)
        if a.dry_run_pace > 0:
            time.sleep(a.dry_run_pace)
    card = finish(out_dir, cfg, tl, vl, best, work / "checkpoints" / best["name"], budget,
                  {"steps_done": sim_total, "stop_reason": "dry-run", "epochs_completed": round(sim_total / sim_spe, 4)})
    probs = check_adapter(out_dir / "adapter", a.lora_rank)
    log(f"simulated {sim_total} steps -> {out_dir}/{{train-log.csv,val-log.csv,train-config.json,curves.png,"
        f"model-card.json,adapter/,weights/adapter.tar.gz}}")
    log(f"fake adapter check: {'ok' if not probs else probs} · tar sha256 {card['files'][0]['sha256'][:16]}…")
    log("real run would serve with:\n" + serve_hint(out_dir, a.lora_rank, a.model))
    log("DRY-RUN OK (no torch, no GPU, nothing written outside the temp dir)")
    return 0


# ====================================================================== real training (GPU)
def seed_everything(seed: int) -> None:
    import numpy as np
    import torch
    import transformers
    random.seed(seed)
    np.random.seed(seed % 2**32)
    torch.manual_seed(seed)
    torch.cuda.manual_seed_all(seed)
    transformers.set_seed(seed)
    torch.backends.cudnn.deterministic = True
    torch.backends.cudnn.benchmark = False


def load_base(model_id: str, attn: str):
    import torch
    try:
        from transformers import Qwen3VLForConditionalGeneration as M
    except ImportError:
        from transformers import AutoModelForImageTextToText as M
    return M.from_pretrained(model_id, torch_dtype=torch.bfloat16, attn_implementation=attn)


class Collator:
    """Builds (prompt + target + <|im_end|>) batches; loss only on the answer tokens."""

    def __init__(self, processor, system: str, image_size: int, side: str):
        self.proc, self.size, self.side = processor, image_size, side
        self.tok = processor.tokenizer
        self.prompt_text = processor.apply_chat_template(P.build_messages(system), tokenize=False,
                                                         add_generation_prompt=True)
        self.head_ids = self.tok(ASSISTANT_HEAD, add_special_tokens=False).input_ids
        self.mismatch = 0

    def encode(self, recs: list[dict], with_target: bool):
        import torch
        self.tok.padding_side = self.side
        images = [C.prepare_image(r["path"], self.size) for r in recs]
        texts = [self.prompt_text + (r["target"] + IM_END if with_target else "") for r in recs]
        enc = self.proc(text=texts, images=images, return_tensors="pt", padding=True)
        enc.pop("token_type_ids", None)
        if not with_target:
            return enc
        ids, am = enc["input_ids"], enc["attention_mask"]
        labels = torch.full_like(ids, -100)
        for i, r in enumerate(recs):
            suf = self.tok(r["target"] + IM_END, add_special_tokens=False).input_ids
            n = int(am[i].sum())  # right padding: valid tokens are [0, n)
            s = n - len(suf)
            if ids[i, s:n].tolist() != suf:  # tokenizer merged across the boundary -> find the assistant header
                self.mismatch += 1
                row = ids[i, :n].tolist()
                h = len(self.head_ids)
                s = max((j + h for j in range(n - h + 1) if row[j:j + h] == self.head_ids), default=n)
            labels[i, s:n] = ids[i, s:n]
        enc["labels"] = labels
        return enc

    def __call__(self, recs):
        return self.encode(recs, with_target=True)


def run_real(a) -> int:
    rehearsal = a.steps is not None
    seed, tag, warns = C.resolve_seed_tag(dry_run=False)
    for w in warns:
        log("warning:", w)
    results = a.results or C.default_results()
    data_dir = a.data_dir or C.default_data_dir()
    work = a.work_dir or C.expand(os.environ.get("HW_WORK", "~/hw/work/train"))
    out_dir = a.out_dir or (work / f"rehearsal-steps{a.steps}" if rehearsal else results / "train")
    split_path = a.split or results / "train" / "split.json"
    prompt_path = a.prompt or results / "train" / "prompt.md"
    budget = Budget(a.time_budget_min, a.phase_file, rehearsal)
    if not rehearsal and not a.allow_any_phase and budget.phase != "train":
        log(f"{a.phase_file} = {budget.phase or '(missing)'}; run `echo train > {a.phase_file}` first "
            "(train-log.csv lines must be inside the `train` phase) or use --steps N for a rehearsal")
        return 2
    if budget.left() < (a.save_reserve_min + 2) * 60:
        log(f"only {budget.left() / 60:.1f} min left of the {a.time_budget_min:g}-min budget (from {budget.source}); refuse")
        return 2

    system = load_prompt(prompt_path)
    train, val, _ = load_data(data_dir, split_path, not a.no_verify_sha)
    for r in train + val:
        r["target"] = target_of(r)
    usable = [r for r in train if r["target"]]
    val_items = pick_val(val, a.val_limit if a.val_limit is not None else (16 if rehearsal else None))
    val_loss_items = [r for r in val_items if r["target"]]
    log(f"tag {tag} · seed {seed} · train {len(usable)}/{len(train)} usable · val {len(val_items)} per eval · out {out_dir}")

    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
    import torch
    from torch.utils.data import DataLoader
    from transformers import AutoProcessor
    from peft import LoraConfig, get_peft_model

    if not torch.cuda.is_available():
        log("CUDA is not available; use --dry-run on machines without a GPU")
        return 2
    seed_everything(seed)
    dev = torch.device("cuda:0")
    processor = AutoProcessor.from_pretrained(a.model)
    model = load_base(a.model, a.attn)
    if a.gradient_checkpointing:
        model.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})
        model.enable_input_require_grads()
        model.config.use_cache = False
    model = get_peft_model(model, LoraConfig(r=a.lora_rank, lora_alpha=a.lora_alpha, lora_dropout=a.lora_dropout,
                                             target_modules=LORA_REGEX, bias="none"))
    lora_mods = [n for n, m in model.named_modules() if hasattr(m, "lora_A") and len(getattr(m, "lora_A", {}))]
    outside = [n for n in lora_mods if "language_model" not in n or "visual" in n]
    if not lora_mods or outside:
        raise SystemExit(f"[guard] LoRA modules outside language_model: {outside[:5]} (found {len(lora_mods)})")
    for p in model.parameters():
        if p.requires_grad:
            p.data = p.data.float()
    model.to(dev)
    n_tr = sum(p.numel() for p in model.parameters() if p.requires_grad)
    log(f"LoRA on {len(lora_mods)} language_model modules · trainable {n_tr / 1e6:.2f} M params · "
        f"GPU {torch.cuda.get_device_name(0)}")

    coll_tr = Collator(processor, system, a.image_size, side="right")
    coll_gen = Collator(processor, system, a.image_size, side="left")
    spe = math.ceil(len(usable) / (a.batch_size * a.grad_accum))
    total = spe * a.epochs if a.steps is None else min(a.steps, spe * a.epochs)
    plan = {"steps_per_epoch": spe, "planned_steps": total, "effective_batch": a.batch_size * a.grad_accum}
    trainable = [p for p in model.parameters() if p.requires_grad]
    opt = torch.optim.AdamW(trainable, lr=a.lr, weight_decay=a.weight_decay)
    sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: lr_factor(s, a.warmup_steps, total))

    out_dir.mkdir(parents=True, exist_ok=True)
    tl, vl = open_logs(out_dir, a.force)
    cfg = base_config(a, seed, tag, len(usable), len(val_items), plan, budget, prompt_path, split_path, rehearsal)
    cfg.update({"gpu_name": torch.cuda.get_device_name(0), "versions": versions(),
                "processor_image_size": _jsonable(getattr(processor.image_processor, "size", None)),
                "chat_prompt_prefix_sha256": C.sha256_bytes(coll_tr.prompt_text.encode())})
    C.write_json(out_dir / "train-config.json", cfg)
    ckpt_root = work / ("rehearsal-checkpoints" if rehearsal else "checkpoints")
    val_root = work / ("rehearsal-val" if rehearsal else "val")

    @torch.no_grad()
    def validate(step: int, epoch: float) -> dict:
        t0 = time.time()
        model.eval()
        loss_sum, tok_sum = 0.0, 0
        for i in range(0, len(val_loss_items), a.batch_size):
            enc = coll_tr(val_loss_items[i:i + a.batch_size]).to(dev)
            with torch.autocast("cuda", dtype=torch.bfloat16):
                out = model(**enc)
            n = int((enc["labels"][:, 1:] != -100).sum())
            loss_sum += float(out.loss) * n
            tok_sum += n
        pairs, rows = [], []
        for i in range(0, len(val_items), a.val_batch_size):
            chunk = val_items[i:i + a.val_batch_size]
            enc = coll_gen.encode(chunk, with_target=False).to(dev)
            with torch.autocast("cuda", dtype=torch.bfloat16):
                gen = model.generate(**enc, max_new_tokens=C.MAX_TOKENS, do_sample=False, use_cache=True,
                                     temperature=None, top_p=None, top_k=None)
            texts = processor.batch_decode(gen[:, enc["input_ids"].shape[1]:], skip_special_tokens=True)
            for r, t in zip(chunk, texts):
                ans = C.parse_answer(t)
                pairs.append((ans, truth_of(r)))
                rows.append({"row": r["row"], "id": r["id"], "text": t, "answer": ans, "truth": truth_of(r)})
        acc = C.acc_scores(pairs)
        val_root.mkdir(parents=True, exist_ok=True)
        with open(val_root / f"step-{step:05d}.jsonl", "w", encoding="utf-8") as f:
            for row in rows:
                f.write(json.dumps(row, ensure_ascii=False) + "\n")
        vloss = loss_sum / max(1, tok_sum)
        vl.row(tag, C.utc_now_iso(), fmt_epoch(epoch), step, f"{vloss:.4f}", f"{acc['acc_mean']:.2f}")
        name = f"step-{step:05d}"
        model.save_pretrained(ckpt_root / name)
        patch_adapter_config(ckpt_root / name, a.model)
        model.train()
        dt = time.time() - t0
        log(f"VAL step {step} epoch {epoch:.3f}: val_loss {vloss:.4f} acc_mean {acc['acc_mean']:.2f} "
            f"(cat {acc['acc_category']:.1f} gen {acc['acc_gender']:.1f} col {acc['acc_colour']:.1f}) "
            f"unparsed {sum(1 for x, _ in pairs if x is None)} · {dt:.0f}s")
        return {"name": name, "step": step, "epoch": round(epoch, 4), "val_metric": round(acc["acc_mean"], 4),
                "val_loss": round(vloss, 6), "seconds": dt, **{k: round(v, 4) for k, v in acc.items() if k != "n"}}

    reserve = a.save_reserve_min * 60
    val_est = a.val_reserve_min * 60 * (len(val_items) / max(1, len(val)) if not rehearsal else 0.2)
    best, evals, step, epoch_f, stop_reason = None, [], 0, 0.0, "completed"
    if a.export_merged:
        reserve += 4 * 60
    model.train()
    try:
        for ep in range(a.epochs):
            g = torch.Generator()
            g.manual_seed(seed + ep)
            loader = DataLoader(usable, batch_size=a.batch_size, shuffle=True, generator=g, collate_fn=coll_tr,
                                num_workers=a.num_workers, drop_last=False, persistent_workers=False,
                                worker_init_fn=lambda w: random.seed(seed + ep * 1000 + w))
            nb, micro, losses = len(loader), 0, []
            for bi, batch in enumerate(loader):
                if micro == 0:
                    if a.steps is not None and step >= a.steps:
                        stop_reason = f"--steps {a.steps}"
                        break
                    if budget.left() < reserve + val_est:
                        stop_reason = f"time budget ({budget.elapsed() / 60:.1f} of {a.time_budget_min:g} min used)"
                        break
                    torch.cuda.reset_peak_memory_stats(dev)
                batch = batch.to(dev)
                with torch.autocast("cuda", dtype=torch.bfloat16):
                    out = model(**batch)
                (out.loss / a.grad_accum).backward()
                losses.append(float(out.loss))
                micro += 1
                if micro == a.grad_accum or bi == nb - 1:
                    torch.nn.utils.clip_grad_norm_(trainable, a.max_grad_norm)
                    lr = sched.get_last_lr()[0]
                    opt.step()
                    sched.step()
                    opt.zero_grad(set_to_none=True)
                    step += 1
                    epoch_f = ep + (bi + 1) / nb
                    mem = torch.cuda.max_memory_allocated(dev) // 2**20
                    tl.row(tag, C.utc_now_iso(), step, fmt_epoch(epoch_f), f"{sum(losses) / len(losses):.4f}",
                           f"{lr:.3e}", mem)
                    if step == 1 or step % 10 == 0:
                        log(f"step {step}/{total} epoch {epoch_f:.3f} loss {sum(losses) / len(losses):.4f} "
                            f"lr {lr:.2e} mem {mem} MB · {budget.elapsed() / 60:.1f} min used, {budget.left() / 60:.1f} left")
                    micro, losses = 0, []
            else:
                epoch_f = ep + 1.0
                res = validate(step, epoch_f)
                evals.append(res)
                val_est = res["seconds"] * 1.2
                if best is None or (res["val_metric"], -res["val_loss"]) > (best["val_metric"], -best["val_loss"]):
                    best = res
                continue
            break
    except KeyboardInterrupt:
        stop_reason = "interrupted (Ctrl-C)"
        opt.zero_grad(set_to_none=True)
    if step > 0 and (not evals or evals[-1]["step"] != step):
        res = validate(step, epoch_f)
        evals.append(res)
        if best is None or (res["val_metric"], -res["val_loss"]) > (best["val_metric"], -best["val_loss"]):
            best = res
    log(f"stopped: {stop_reason} · {step} steps · coll mismatches {coll_tr.mismatch}")
    if best is None:
        log("no optimizer step was taken; nothing to save")
        return 1
    card = finish(out_dir, cfg, tl, vl, best, ckpt_root / best["name"], budget,
                  {"steps_done": step, "epochs_completed": round(epoch_f, 4), "stop_reason": stop_reason,
                   "evaluations": evals, "label_boundary_fallbacks": coll_tr.mismatch})
    if a.export_merged:
        del model, opt
        torch.cuda.empty_cache()
        merge(a.model, out_dir / "adapter", a.export_merged, a.attn)
    log(f"selected {best['name']} (epoch {best['epoch']}, val_metric {best['val_metric']:.2f}) -> {out_dir / 'adapter'}")
    log(f"weights/adapter.tar.gz sha256 {card['files'][0]['sha256']} · train_seconds {card['train_seconds']}")
    log(("rehearsal done; now check vLLM loads it:\n" if rehearsal else "serve with:\n") + serve_hint(out_dir, a.lora_rank, a.model))
    return 0


def merge(model_id: str, adapter: Path, dest: Path, attn: str = "sdpa") -> None:
    """Fallback of DESIGN 5.1: base + LoRA merged into a full model served on the same ports."""
    from peft import PeftModel
    from transformers import AutoProcessor
    probs = check_adapter(adapter)
    if probs:
        raise SystemExit(f"[merge] adapter problems: {probs}")
    base = load_base(model_id, attn)
    merged = PeftModel.from_pretrained(base, str(adapter)).merge_and_unload()
    dest.mkdir(parents=True, exist_ok=True)
    merged.save_pretrained(dest, safe_serialization=True)
    AutoProcessor.from_pretrained(model_id).save_pretrained(dest)
    log(f"merged model -> {dest} (serve it with `vllm serve {dest} --served-model-name trained`; record in SERVING.md)")


def versions() -> dict:
    out = {"python": sys.version.split()[0]}
    for mod in ("torch", "transformers", "peft", "accelerate", "PIL"):
        try:
            out[mod] = __import__(mod).__version__
        except Exception:  # noqa: BLE001
            pass
    return out


def _jsonable(x):
    try:
        json.dumps(x)
        return x
    except TypeError:
        return dict(x) if hasattr(x, "keys") else str(x)


# ====================================================================== main
def main(argv=None) -> int:
    a = parse_args(argv)
    if a.check_adapter:
        probs = check_adapter(a.check_adapter, a.lora_rank if "--lora-rank" in (argv or sys.argv) else None)
        print(json.dumps({"adapter": str(a.check_adapter), "ok": not probs, "problems": probs}, indent=2))
        return 0 if not probs else 1
    try:
        if a.dry_run:
            return dry_run(a)
        if a.merge_only:
            merge(a.model, a.adapter, a.export_merged, a.attn)
            return 0
        return run_real(a)
    except C.EnvError as e:
        log(str(e))
        return 2


if __name__ == "__main__":
    sys.exit(main())
