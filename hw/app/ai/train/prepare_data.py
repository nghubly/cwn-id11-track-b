#!/usr/bin/env python3
"""prepare_data.py — phase `setup` (M1) for ShopSnap · FR-14 · NFR-07 · K6.

Downloads ashraq/fashion-product-images-small (split `train`), keeps ONLY
  train      = rows 1,000–8,999  (8,000 items)
  validation = rows 9,000–9,999  (1,000 items)
(row numbers start at 0) and writes

  <results>/train/split.json   {"train": [{"id","sha256"}...], "val": [...]}  sha256 of the image file bytes
  <results>/train/labels.json  {"category": [...], "gender": [...], "colour": [...]}  values seen in TRAIN rows only
  <results>/train/DATA-CARD.md counts per field for train / val, license, revision, checks
  <data>/images/<id>.jpg       original image bytes (never re-encoded -> sha256 == split.json)
  <data>/train.jsonl · val.jsonl  manifest used by train.py (row, id, file, sha256, labels, description)

Rows 0–999 and >= 10,000 are never decoded, written or used: the script asks `datasets`
for the slice train[1000:10000] only. The hidden test set is never read here.

Env: HW_TAG or STUDENT_TAG (tag) · SEED or NONCE (recorded only) · HW_RESULTS (~/hw/results) · HW_DATA (~/hw/data/fashion)

Examples:
  python3 prepare_data.py --dry-run                 # no network / GPU: synthetic rows -> /tmp/shopsnap-prepare-dryrun
  echo setup > ~/hw/PHASE && python3 prepare_data.py   # real run on the rented machine
"""
from __future__ import annotations

import argparse
import collections
import io
import json
import random
import statistics
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import common as C  # noqa: E402

REQUIRED_COLUMNS = ("id", "image", "masterCategory", "gender", "baseColour", "productDisplayName")


def parse_args(argv=None):
    ap = argparse.ArgumentParser(
        description="Build train (rows 1000-8999) / validation (rows 9000-9999) from "
                    f"{C.DATASET_ID} -> split.json · labels.json · DATA-CARD.md",
        formatter_class=argparse.RawDescriptionHelpFormatter, epilog=__doc__.split("Examples:")[1])
    ap.add_argument("--results", type=C.expand, default=None,
                    help="results root (default $HW_RESULTS or ~/hw/results); files go to <results>/train/")
    ap.add_argument("--data-dir", type=C.expand, default=None,
                    help="where images + train.jsonl/val.jsonl go (default $HW_DATA or ~/hw/data/fashion)")
    ap.add_argument("--dataset", default=C.DATASET_ID, help=argparse.SUPPRESS)
    ap.add_argument("--revision", default=None, help="dataset git revision to pin (default: latest main; the resolved sha is recorded)")
    ap.add_argument("--force", action="store_true", help="overwrite existing split.json / manifests")
    ap.add_argument("--dry-run", action="store_true",
                    help="no network, no GPU: synthesize a few rows and run the whole writing pipeline into a temp dir")
    ap.add_argument("--dry-run-rows", type=int, default=40, help="dry-run: synthetic train rows (val = 1/4 of it)")
    return ap.parse_args(argv)


# ---------------------------------------------------------------- sources
def image_ext(b: bytes) -> str:
    if b[:3] == b"\xff\xd8\xff":
        return "jpg"
    if b[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    return "bin"


def iter_real_rows(dataset: str, revision: str | None):
    """Yield (row, record) for rows 1000..9999 only."""
    from datasets import Image as HFImage, load_dataset
    split = f"train[{C.TRAIN_FIRST}:{C.VAL_LAST + 1}]"
    print(f"[prepare] load_dataset({dataset!r}, split={split!r}, revision={revision!r})", flush=True)
    ds = load_dataset(dataset, split=split, revision=revision)
    missing = [c for c in REQUIRED_COLUMNS if c not in ds.column_names]
    if missing:
        raise SystemExit(f"dataset is missing columns {missing}; columns = {ds.column_names}")
    expected = C.VAL_LAST + 1 - C.TRAIN_FIRST
    if len(ds) != expected:
        raise SystemExit(f"slice returned {len(ds)} rows, expected {expected}")
    ds = ds.cast_column("image", HFImage(decode=False))       # keep original bytes
    for i, ex in enumerate(ds):
        img = ex["image"] or {}
        b = img.get("bytes")
        if b is None and img.get("path"):
            b = Path(img["path"]).read_bytes()
        if not b:
            raise SystemExit(f"row {C.TRAIN_FIRST + i}: no image bytes")
        yield C.TRAIN_FIRST + i, {
            "id": str(ex["id"]), "bytes": b,
            "category": ex.get("masterCategory"), "gender": ex.get("gender"), "colour": ex.get("baseColour"),
            "description": ex.get("productDisplayName"),
            "subCategory": ex.get("subCategory"), "articleType": ex.get("articleType"),
            "season": ex.get("season"), "usage": ex.get("usage"), "year": ex.get("year"),
        }


def iter_fake_rows(n_train: int, seed: int):
    """Synthetic stand-in with the same shape (dry-run only)."""
    from PIL import Image, ImageDraw
    rnd = random.Random(seed)
    cats = ["Apparel", "Accessories", "Footwear", "Personal Care"]
    gens = ["Men", "Women", "Unisex", "Boys", "Girls"]
    cols = ["Black", "White", "Navy Blue", "Blue", "Red", "Grey", "Brown", "Pink"]
    n_val = max(2, n_train // 4)
    rows = [C.TRAIN_FIRST + i for i in range(n_train)] + [C.VAL_FIRST + i for i in range(n_val)]
    for k, row in enumerate(rows):
        w, h = (49, 80) if k == 3 else (60, 80)
        im = Image.new("RGB", (w, h), tuple(rnd.randrange(256) for _ in range(3)))
        ImageDraw.Draw(im).rectangle([8, 10, w - 8, h - 12], outline=(255, 255, 255))
        buf = io.BytesIO()
        im.save(buf, format="JPEG", quality=90)
        c, g, col = rnd.choice(cats), rnd.choice(gens), rnd.choice(cols)
        yield row, {"id": str(50000 + row), "bytes": buf.getvalue(), "category": c, "gender": g,
                    "colour": None if k == 5 else col, "description": f"Dry Run {g} {col} {c} Item {row}",
                    "subCategory": None, "articleType": None, "season": None, "usage": None, "year": None}


def hub_info(dataset: str, revision: str | None) -> dict:
    """Best-effort: resolved revision sha + license from the dataset card."""
    out = {"sha": revision or "unknown", "license": None}
    try:
        from huggingface_hub import HfApi
        info = HfApi().dataset_info(dataset, revision=revision)
        out["sha"] = info.sha or out["sha"]
        card = getattr(info, "card_data", None) or getattr(info, "cardData", None)
        lic = None
        if card is not None:
            lic = card.get("license") if hasattr(card, "get") else getattr(card, "license", None)
        if not lic:
            lic = next((t.split(":", 1)[1] for t in (info.tags or []) if t.startswith("license:")), None)
        out["license"] = lic
    except Exception as e:  # noqa: BLE001 - offline is fine, recorded as unknown
        out["error"] = f"{type(e).__name__}: {e}"
    return out


# ---------------------------------------------------------------- main work
def build(rows_iter, data_dir: Path, out_dir: Path, expect_counts: tuple[int, int] | None):
    from PIL import Image
    img_dir = data_dir / "images"
    img_dir.mkdir(parents=True, exist_ok=True)
    split = {"train": [], "val": []}
    manifest = {"train": [], "val": []}
    used_names: set[str] = set()
    for row, r in rows_iter:
        if C.TRAIN_FIRST <= row <= C.TRAIN_LAST:
            part = "train"
        elif C.VAL_FIRST <= row <= C.VAL_LAST:
            part = "val"
        else:  # cannot happen with the slice, but never let a forbidden row through
            raise SystemExit(f"[guard] row {row} is outside 1000-9999")
        b = r["bytes"]
        sha = C.sha256_bytes(b)
        ext = image_ext(b)
        name = f"{r['id']}.{ext}"
        if name in used_names:
            name = f"{r['id']}_r{row}.{ext}"
        used_names.add(name)
        (img_dir / name).write_bytes(b)
        with Image.open(io.BytesIO(b)) as im:
            w, h = im.size
        split[part].append({"id": r["id"], "sha256": sha})
        rec = {"row": row, "id": r["id"], "file": f"images/{name}", "sha256": sha, "width": w, "height": h,
               "format": ext}
        for k in ("category", "gender", "colour", "description"):
            v = r.get(k)
            rec[k] = v.strip() if isinstance(v, str) and v.strip() else None
        for k in ("subCategory", "articleType", "season", "usage", "year"):
            rec[k] = r.get(k)
        manifest[part].append(rec)
        n = len(manifest["train"]) + len(manifest["val"])
        if n % 1000 == 0:
            print(f"[prepare] {n} rows written", flush=True)

    if expect_counts and (len(split["train"]), len(split["val"])) != expect_counts:
        raise SystemExit(f"counts train={len(split['train'])} val={len(split['val'])} != {expect_counts}")
    C.check_rows(manifest["train"], C.TRAIN_FIRST, C.TRAIN_LAST, "train")
    C.check_rows(manifest["val"], C.VAL_FIRST, C.VAL_LAST, "val")

    for part in ("train", "val"):
        with open(data_dir / f"{part}.jsonl", "w", encoding="utf-8") as f:
            for rec in manifest[part]:
                f.write(json.dumps(rec, ensure_ascii=False) + "\n")

    labels = {k: sorted({rec[k] for rec in manifest["train"] if rec[k]}) for k in C.LABEL_FIELDS}
    C.write_json(out_dir / "split.json", split, indent=None)
    C.write_json(out_dir / "labels.json", labels)
    return split, manifest, labels


def table(counter_train, counter_val, title: str, labels: list[str]) -> str:
    keys = sorted(set(counter_train) | set(counter_val), key=lambda k: (-counter_train.get(k, 0), str(k)))
    lines = [f"| {title} | train | validation | ใน labels.json |", "|---|---:|---:|:---:|"]
    for k in keys:
        name = "(ว่าง)" if k is None else str(k)
        lines.append(f"| {name} | {counter_train.get(k, 0):,} | {counter_val.get(k, 0):,} | {'✓' if k in labels else '—'} |")
    lines.append(f"| **รวม** | **{sum(counter_train.values()):,}** | **{sum(counter_val.values()):,}** | |")
    return "\n".join(lines)


def data_card(manifest, labels, info, tag, seed, out_dir: Path, dry_run: bool) -> str:
    tr, va = manifest["train"], manifest["val"]

    def cnt(part, k):
        return collections.Counter(rec[k] for rec in part)

    def dup(part):
        c = collections.Counter(rec["sha256"] for rec in part)
        return sum(v - 1 for v in c.values() if v > 1)

    cross = len({r["sha256"] for r in tr} & {r["sha256"] for r in va})
    sizes = collections.Counter(f"{r['width']}×{r['height']}" for r in tr + va)
    fmts = collections.Counter(r["format"] for r in tr + va)
    dl = [len((r["description"] or "").strip()) for r in tr]
    lic = info.get("license") or "ไม่พบใน dataset card — ตรวจหน้า Dataset ด้วยตาแล้วแก้บรรทัดนี้"
    val_only = {k: sorted({r[k] for r in va if r[k]} - set(labels[k])) for k in C.LABEL_FIELDS}
    miss = {k: (sum(1 for r in tr if not r[k]), sum(1 for r in va if not r[k])) for k in C.FIELDS}
    s = []
    s.append("# DATA-CARD · ShopSnap" + (" (DRY-RUN · ข้อมูลสังเคราะห์)" if dry_run else ""))
    s.append("")
    s.append(f"- **tag:** `{tag}` · **SEED:** `{seed}` (การแบ่งข้อมูลกำหนดด้วยเลขแถวตามโจทย์ ไม่ได้สุ่ม)")
    s.append(f"- **Dataset:** [`{C.DATASET_ID}`](https://huggingface.co/datasets/{C.DATASET_ID}) split `train` · revision `{info.get('sha')}`")
    s.append(f"- **License (จาก dataset card):** {lic}")
    s.append(f"- **สร้างเมื่อ (UTC):** {C.utc_now_iso()} · โดย `ai/train/prepare_data.py`")
    s.append("")
    s.append("## การแบ่ง")
    s.append("")
    s.append("| ชุด | แถว (เริ่มที่ 0) | จำนวน |")
    s.append("|---|---|---:|")
    s.append(f"| train | {C.TRAIN_FIRST:,}–{C.TRAIN_LAST:,} | {len(tr):,} |")
    s.append(f"| validation | {C.VAL_FIRST:,}–{C.VAL_LAST:,} | {len(va):,} |")
    s.append(f"| **รวม** | | **{len(tr) + len(va):,}** |")
    s.append("")
    s.append("- โหลดด้วย `load_dataset(..., split=\"train[1000:10000]\")` · แถว 0–999 และ ≥ 10,000 ไม่ถูกถอดรหัส ไม่ถูกเขียน และไม่ถูกใช้ในการเทรน การเลือก checkpoint หรือการปรับ prompt (NFR-07 · K6)")
    s.append("- ไฟล์ภาพเก็บเป็นไบต์ต้นฉบับ (ไม่เข้ารหัสใหม่) · `split.json` เก็บ sha256 ของไฟล์ภาพเหล่านี้")
    s.append("- ชุดวัดผลลับไม่ถูกอ่านในขั้นนี้และทุกขั้นของการเทรน")
    s.append("")
    s.append("## ช่องคำตอบ ← คอลัมน์ของ Dataset")
    s.append("")
    s.append("| ช่อง | คอลัมน์ | ค่าว่าง train | ค่าว่าง validation |")
    s.append("|---|---|---:|---:|")
    for k in C.FIELDS:
        s.append(f"| `{k}` | `{C.COLUMN_OF[k]}` | {miss[k][0]} | {miss[k][1]} |")
    s.append("")
    s.append("รายการ train ที่ช่อง category/gender/colour ว่างยังอยู่ใน `split.json` (จำนวนต้องครบ 8,000) แต่ `train.py` ข้ามรายการนั้นตอนคิด loss")
    s.append("")
    for k, title in (("category", "category (`masterCategory`)"), ("gender", "gender"), ("colour", "colour (`baseColour`)")):
        s.append(f"## การกระจาย · {title}")
        s.append("")
        s.append(table(cnt(tr, k), cnt(va, k), k, labels[k]))
        s.append("")
        if val_only[k]:
            s.append(f"ค่าที่พบใน validation แต่ไม่พบใน train (โมเดลจึงตอบไม่ได้): {', '.join(val_only[k])}")
            s.append("")
    s.append("## ภาพ")
    s.append("")
    s.append("| ขนาด (กว้าง×สูง) | จำนวน |")
    s.append("|---|---:|")
    for k, v in sizes.most_common(8):
        s.append(f"| {k} | {v:,} |")
    s.append("")
    s.append("- ชนิดไฟล์: " + " · ".join(f"{k} {v:,}" for k, v in fmts.most_common()))
    s.append(f"- sha256 ซ้ำภายใน train: {dup(tr)} · ภายใน validation: {dup(va)} · ซ้ำข้าม train/validation: {cross}")
    if dl:
        s.append(f"- ความยาว `productDisplayName` (train, code point): ต่ำสุด {min(dl)} · มัธยฐาน {statistics.median(dl):g} · สูงสุด {max(dl)} · < 20 ตัว {sum(1 for x in dl if x < 20):,} · > 200 ตัว {sum(1 for x in dl if x > 200):,}")
    s.append("")
    s.append("## ไฟล์ผล")
    s.append("")
    for name in ("split.json", "labels.json"):
        p = out_dir / name
        s.append(f"- `{name}` sha256 `{C.sha256_file(p)}`")
    s.append(f"- `labels.json`: category {len(labels['category'])} ค่า · gender {len(labels['gender'])} ค่า · colour {len(labels['colour'])} ค่า (จากแถว train เท่านั้น)")
    s.append("")
    return "\n".join(s)


def main(argv=None) -> int:
    a = parse_args(argv)
    try:
        seed, tag, warns = C.resolve_seed_tag(dry_run=a.dry_run)
    except C.EnvError as e:
        C.eprint(f"[prepare] {e}")
        return 2
    for w in warns:
        C.eprint(f"[prepare] warning: {w}")

    if a.dry_run:
        root = Path(tempfile.gettempdir()) / "shopsnap-prepare-dryrun"
        results = a.results or root / "results"
        data_dir = a.data_dir or root / "data"
        rows = iter_fake_rows(a.dry_run_rows, seed)
        info = {"sha": "dry-run", "license": "dry-run (synthetic)"}
        expect = (a.dry_run_rows, max(2, a.dry_run_rows // 4))
    else:
        results = a.results or C.default_results()
        data_dir = a.data_dir or C.default_data_dir()
        info = hub_info(a.dataset, a.revision)
        rev = a.revision or (info["sha"] if info.get("sha") not in (None, "unknown") else None)
        rows = iter_real_rows(a.dataset, rev)
        expect = (C.TRAIN_COUNT, C.VAL_COUNT)

    out_dir = results / "train"
    if (out_dir / "split.json").exists() and not a.force and not a.dry_run:
        C.eprint(f"[prepare] {out_dir / 'split.json'} exists; use --force to rebuild")
        return 1
    out_dir.mkdir(parents=True, exist_ok=True)
    print(f"[prepare] tag={tag} data_dir={data_dir} out={out_dir}", flush=True)

    split, manifest, labels = build(rows, data_dir, out_dir, expect)
    card = data_card(manifest, labels, info, tag, seed, out_dir, a.dry_run)
    (out_dir / "DATA-CARD.md").write_text(card, encoding="utf-8")

    print(f"[prepare] train={len(split['train'])} val={len(split['val'])} "
          f"labels: category={len(labels['category'])} gender={len(labels['gender'])} colour={len(labels['colour'])}")
    for name in ("split.json", "labels.json", "DATA-CARD.md"):
        print(f"[prepare] wrote {out_dir / name}")
    print(f"[prepare] wrote {data_dir / 'train.jsonl'} · {data_dir / 'val.jsonl'} · {data_dir / 'images'}/")
    print("[prepare] next: python3 prompt.py   (creates prompt.md from labels.json)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
