"""Shared helpers for ai/train (prepare_data.py · prompt.py · train.py).

Pure stdlib + Pillow (Pillow only for the resize helpers) so that every script's
--help and --dry-run work without torch / GPU.

Contract with the rest of the system (DESIGN 5.1 · PROBLEM 2–3 · README-central):
  * Dataset rows: train = 1,000–8,999 · validation = 9,000–9,999 · nothing else.
  * SEED / tag come from the environment (SEED or NONCE · HW_TAG or STUDENT_TAG).
  * Image pre-processing identical to web/lib/image.ts and ai/eval, ai/loadgen:
      long side -> image_size, keep aspect ratio, other side = floor(x * size / long + 0.5)
      (JS Math.round), bicubic (Pillow BICUBIC == sharp kernel "cubic", Catmull-Rom),
      then encoded as JPEG quality 95 -> data:image/jpeg;base64.
"""
from __future__ import annotations

import datetime as _dt
import hashlib
import io
import json
import math
import os
import re
import sys
from pathlib import Path

DATASET_ID = "ashraq/fashion-product-images-small"
BASE_MODEL = "Qwen/Qwen3-VL-2B-Instruct"

TRAIN_FIRST, TRAIN_LAST = 1000, 8999          # inclusive · 8,000 rows
VAL_FIRST, VAL_LAST = 9000, 9999              # inclusive · 1,000 rows
TRAIN_COUNT = TRAIN_LAST - TRAIN_FIRST + 1
VAL_COUNT = VAL_LAST - VAL_FIRST + 1

DEFAULT_IMAGE_SIZE = 384                      # 60x80 -> 288x384 (both multiples of 32 = Qwen3-VL patch 16 x merge 2)
JPEG_QUALITY = 95
USER_TEXT = "Label this product."
MAX_TOKENS = 160
FIELDS = ("category", "gender", "colour", "description")
LABEL_FIELDS = ("category", "gender", "colour")
# dataset column -> answer field
COLUMN_OF = {"category": "masterCategory", "gender": "gender", "colour": "baseColour",
             "description": "productDisplayName"}


# ---------------------------------------------------------------- env / paths
def expand(p: str | os.PathLike) -> Path:
    return Path(os.path.expandvars(os.path.expanduser(str(p)))).resolve()


def default_results() -> Path:
    return expand(os.environ.get("HW_RESULTS", "~/hw/results"))


def default_data_dir() -> Path:
    return expand(os.environ.get("HW_DATA", "~/hw/data/fashion"))


def seed_from_nonce(nonce: str) -> int:
    return int(hashlib.sha256(nonce.encode()).hexdigest()[:8], 16)


class EnvError(RuntimeError):
    pass


def resolve_seed_tag(dry_run: bool = False) -> tuple[int, str, list[str]]:
    """Return (seed, tag, warnings). SEED and tag are read from env, never hard-coded.

    SEED: env SEED, else computed from env NONCE (README-central formula). If both are set
    they must agree. tag: env HW_TAG, else STUDENT_TAG (same variable the web uses).
    In --dry-run missing values fall back to placeholders (with a warning)."""
    warns: list[str] = []
    seed_env = os.environ.get("SEED", "").strip()
    nonce = os.environ.get("NONCE", "").strip()
    seed: int | None = None
    if seed_env:
        if not re.fullmatch(r"\d+", seed_env):
            raise EnvError(f"SEED must be a non-negative integer, got {seed_env!r}")
        seed = int(seed_env)
    if nonce:
        s2 = seed_from_nonce(nonce)
        if seed is None:
            seed = s2
        elif seed != s2:
            raise EnvError(f"SEED={seed} does not match sha256(NONCE)[:8]={s2}; fix the env")
    tag = (os.environ.get("HW_TAG") or os.environ.get("STUDENT_TAG") or "").strip()
    if tag and not re.fullmatch(r"hw-\d+[ab]-[a-z0-9]{6}", tag):
        warns.append(f"tag {tag!r} does not look like hw-<no><a|b>-<nonce6>")
    if nonce and tag and not tag.endswith("-" + nonce[:6]):
        warns.append(f"tag {tag!r} does not end with the first 6 chars of NONCE")
    if seed is None:
        if not dry_run:
            raise EnvError("set SEED (or NONCE) in the environment, e.g. export SEED=... ")
        seed = 0
        warns.append("SEED/NONCE not set -> dry-run placeholder seed 0")
    if not tag:
        if not dry_run:
            raise EnvError("set HW_TAG (or STUDENT_TAG) in the environment, e.g. export HW_TAG=hw-..")
        tag = "hw-dryrun"
        warns.append("HW_TAG/STUDENT_TAG not set -> dry-run placeholder tag 'hw-dryrun'")
    return seed, tag, warns


# ---------------------------------------------------------------- time / hashing
def utc_now_iso(ms: bool = False) -> str:
    now = _dt.datetime.now(_dt.timezone.utc)
    if ms:
        return now.strftime("%Y-%m-%dT%H:%M:%S.") + f"{now.microsecond // 1000:03d}Z"
    return now.strftime("%Y-%m-%dT%H:%M:%SZ")


def iso_from_epoch(t: float) -> str:
    return _dt.datetime.fromtimestamp(t, _dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def sha256_bytes(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def sha256_file(p: str | os.PathLike, chunk: int = 1 << 20) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        while True:
            b = f.read(chunk)
            if not b:
                break
            h.update(b)
    return h.hexdigest()


def write_json(path: Path, obj, indent: int | None = 2) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=indent) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def read_jsonl(path: Path) -> list[dict]:
    out = []
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                out.append(json.loads(line))
    return out


# ---------------------------------------------------------------- image (== lib/image.ts)
def resized_dims(width: int, height: int, size: int) -> tuple[int, int]:
    """Long side -> size, keep aspect; short side rounded half-up like JS Math.round."""
    if width <= 0 or height <= 0:
        raise ValueError(f"bad image size {width}x{height}")
    if width >= height:
        return size, max(1, math.floor(height * size / width + 0.5))
    return max(1, math.floor(width * size / height + 0.5)), size


def resize_long_side(img, size: int):
    from PIL import Image  # local import keeps --help free of Pillow
    img = img.convert("RGB")
    w, h = resized_dims(img.width, img.height, size)
    if (w, h) == (img.width, img.height):
        return img
    return img.resize((w, h), Image.BICUBIC)


def encode_jpeg(img, quality: int = JPEG_QUALITY) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=quality)
    return buf.getvalue()


def prepare_image(path_or_img, size: int, jpeg_quality: int | None = JPEG_QUALITY):
    """Exactly what the serving side sends: resize, JPEG round-trip, decode -> RGB PIL image."""
    from PIL import Image
    img = path_or_img if hasattr(path_or_img, "size") else Image.open(path_or_img)
    img = resize_long_side(img, size)
    if jpeg_quality:
        img = Image.open(io.BytesIO(encode_jpeg(img, jpeg_quality))).convert("RGB")
    return img


# ---------------------------------------------------------------- answers / metric
def norm(v) -> str:
    return v.strip().casefold() if isinstance(v, str) else ""


def parse_answer(text: str) -> dict | None:
    """Same acceptance rule as toAnswer (DESIGN 5.2 step 3): JSON object with the 4 string
    fields. Returns {category, gender, colour (trimmed), description} or None."""
    try:
        obj = json.loads(text)
    except (TypeError, ValueError):
        return None
    if not isinstance(obj, dict) or not all(isinstance(obj.get(k), str) for k in FIELDS):
        return None
    return {k: obj[k].strip() for k in FIELDS}


def acc_scores(pairs: list[tuple[dict | None, dict]]) -> dict:
    """pairs = [(answer or None, truth)] -> acc_category/gender/colour/mean (unrounded, 0–100).
    answer None counts wrong in every field (PROBLEM 6)."""
    m = len(pairs)
    if m == 0:
        return {"n": 0, "acc_category": 0.0, "acc_gender": 0.0, "acc_colour": 0.0, "acc_mean": 0.0}
    hits = {k: 0 for k in LABEL_FIELDS}
    for ans, truth in pairs:
        if ans is None:
            continue
        for k in LABEL_FIELDS:
            t = norm(truth.get(k))
            if t and norm(ans.get(k)) == t:
                hits[k] += 1
    acc = {f"acc_{k}": hits[k] * 100.0 / m for k in LABEL_FIELDS}
    acc["acc_mean"] = (acc["acc_category"] + acc["acc_gender"] + acc["acc_colour"]) / 3.0
    acc["n"] = m
    return acc


def round1(x: float) -> float:
    """Half-up to 1 decimal (avoid banker's rounding)."""
    return math.floor(x * 10 + 0.5 + 1e-9) / 10


# ---------------------------------------------------------------- guards
def check_rows(items: list[dict], first: int, last: int, name: str) -> None:
    bad = [it.get("row") for it in items if not (isinstance(it.get("row"), int) and first <= it["row"] <= last)]
    if bad:
        raise SystemExit(f"[guard] {name}: {len(bad)} rows outside {first}-{last} (e.g. {bad[:5]}) -> refuse (K6/NFR-07)")
    rows = [it["row"] for it in items]
    if len(set(rows)) != len(rows):
        raise SystemExit(f"[guard] {name}: duplicated rows")


def eprint(*a, **k) -> None:
    print(*a, file=sys.stderr, **k)
