#!/usr/bin/env python3
"""สร้างไฟล์ทดสอบทุกตัวตาม docs/TEST-DATA.md (ShopSnap · ข้อ 4 แทร็ก B)

ใช้:  python3 e2e/fixtures/make_fixtures.py [--out DIR] [--check]
  - ค่าเริ่มต้น out = e2e/fixtures/files (ข้างไฟล์นี้)
  - --check ตรวจไฟล์ที่มีอยู่ว่าขนาดพิกเซล/ไบต์ตรงตาม manifest โดยไม่สร้างใหม่

กติกา:
  - JPG 60 x 80 (กว้าง x สูง) ทุกไฟล์ ยกเว้น R4 (49/50/51 x 80 · 80 x 49) · สีพื้นตาม hash ของชื่อ
  - G2 ไฟล์ขนาดตรงไบต์: ต่อ 0x00 หลัง EOI (FFD9) ของภาพ 60 x 80 จนครบ (ยังถอดรหัสได้)
  - fake.jpg = ข้อความธรรมดา 20 ไบต์ · kA_f90_d100.gif ≈ 1 KB
เขียน manifest.json (name · bytes · width · height) ไว้ในโฟลเดอร์ผลลัพธ์
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import random
import sys

from PIL import Image, ImageDraw

G2_CAP = 5 * 1024 * 1024  # 5,242,880 ไบต์ (เพดาน G2)
DEFAULT_SIZE = (60, 80)
FAKE_JPG = b"this is not a jpeg!\n"  # 20 ไบต์พอดี

# ---------------------------------------------------------------- รายการไฟล์
# name -> (width, height) สำหรับ JPG/PNG ทั่วไป
SIZED: dict[str, tuple[int, int]] = {}


def add(name: str, size: tuple[int, int] = DEFAULT_SIZE) -> None:
    SIZED[name] = size


# ส่วน 2 · R1–R4 · G7 · Mock
for n in [
    "kA_f49_d100", "kA_f50_d100", "kA_f51_d100",
    "kA_f79_d100", "kA_f80_d100", "kA_f81_d100",
    "kA_f90_d19", "kA_f90_d20", "kA_f90_d21",
    "kA_f90_d199", "kA_f90_d200", "kA_f90_d201",
    "kP_f90_d100", "kA_f90_d100", "kC_f90_d100", "kF_f90_d100",
    "kP_f40_d100",
    "kA_f0_d100", "kA_f100_d100", "kA_f90_d0",
    "kP_f90_d19", "kP_f60_d250", "kC_f85_d30_a",
    "kA_f101_d100", "kA_f90_d2001",
    # G9 · G10 (ไฟล์ต่อสถานะ)
    "kA_f60_d100", "kA_f40_d100",
    # G5
    "kA_f90_d100_fail2", "kA_f90_d100_poison",
]:
    add(n + ".jpg")
add("shirt.jpg")
add("kA_f90_d100_w49.jpg", (49, 80))
add("kA_f90_d100_w50.jpg", (50, 80))
add("kA_f90_d100_w51.jpg", (51, 80))
add("kA_f40_d100_w49.jpg", (49, 80))
add("kA_f90_d100_h49.jpg", (80, 49))
add("kP_f90_d100.png")          # TC-MOCK-4
add("kA_f90_d100.png")          # TC-G2-4
# G1 · NGX: kA_f90_d100_<i> (1..31)
for i in range(1, 32):
    add(f"kA_f90_d100_{i}.jpg")
# G4
for i in range(1, 11):
    add(f"kA_f90_d100_n{i:02d}.jpg")
for i in range(1, 6):
    add(f"kA_f90_d100_ua{i}.jpg")
    add(f"kA_f90_d100_ub{i}.jpg")
# G6: kA_f90_d100_q<i> (1..30 ใช้ซ้ำในการเติมคิว)
for i in range(1, 31):
    add(f"kA_f90_d100_q{i}.jpg")

# G2 ไฟล์ขนาดตรงไบต์
EXACT: dict[str, int] = {
    "kA_f90_d100_m1.jpg": G2_CAP - 1,  # 5,242,879
    "kA_f90_d100_eq.jpg": G2_CAP,      # 5,242,880
    "kA_f90_d100_p1.jpg": G2_CAP + 1,  # 5,242,881
}


# ---------------------------------------------------------------- สร้างภาพ
def colour_of(name: str) -> tuple[int, int, int]:
    h = hashlib.sha256(name.encode()).digest()
    return (h[0], h[1], h[2])


def draw(name: str, size: tuple[int, int]) -> Image.Image:
    bg = colour_of(name)
    img = Image.new("RGB", size, bg)
    d = ImageDraw.Draw(img)
    rng = random.Random(name)
    fg = tuple(255 - c for c in bg)
    # ลวดลายเล็กน้อยให้ไฟล์ไม่เล็กเกินไป (≈ 1–2 KB) และแต่ละไฟล์ต่างกัน
    for _ in range(12):
        x0, y0 = rng.randrange(size[0]), rng.randrange(size[1])
        x1, y1 = x0 + rng.randrange(4, 20), y0 + rng.randrange(4, 20)
        d.rectangle([x0, y0, x1, y1], outline=fg)
    d.text((2, 2), name[:8], fill=fg)
    return img


def encode(img: Image.Image, fmt: str) -> bytes:
    buf = io.BytesIO()
    if fmt == "JPEG":
        img.save(buf, "JPEG", quality=90)
    elif fmt == "PNG":
        img.save(buf, "PNG")
    elif fmt == "GIF":
        img.convert("P", palette=Image.ADAPTIVE).save(buf, "GIF")
    else:
        raise ValueError(fmt)
    return buf.getvalue()


def fmt_of(name: str) -> str:
    ext = name.rsplit(".", 1)[-1].lower()
    return {"jpg": "JPEG", "jpeg": "JPEG", "png": "PNG", "gif": "GIF"}[ext]


def build(out: str) -> list[dict]:
    os.makedirs(out, exist_ok=True)
    manifest: list[dict] = []

    def write(name: str, data: bytes, w: int | None, h: int | None) -> None:
        with open(os.path.join(out, name), "wb") as f:
            f.write(data)
        manifest.append({"name": name, "bytes": len(data), "width": w, "height": h})

    for name, size in SIZED.items():
        write(name, encode(draw(name, size), fmt_of(name)), *size)

    for name, target in EXACT.items():
        base = encode(draw(name, DEFAULT_SIZE), "JPEG")
        assert base.endswith(b"\xff\xd9"), "JPEG ต้องจบด้วย EOI"
        assert len(base) < target
        data = base + b"\x00" * (target - len(base))
        assert len(data) == target
        write(name, data, *DEFAULT_SIZE)

    gif = draw("kA_f90_d100.gif", DEFAULT_SIZE)
    write("kA_f90_d100.gif", encode(gif, "GIF"), *DEFAULT_SIZE)

    assert len(FAKE_JPG) == 20
    write("fake.jpg", FAKE_JPG, None, None)

    manifest.sort(key=lambda m: m["name"])
    with open(os.path.join(out, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=1, ensure_ascii=False)
    return manifest


def check(out: str) -> int:
    path = os.path.join(out, "manifest.json")
    if not os.path.exists(path):
        print(f"ไม่พบ {path} · รันโดยไม่ใส่ --check ก่อน", file=sys.stderr)
        return 1
    bad = 0
    expected_names = set(SIZED) | set(EXACT) | {"kA_f90_d100.gif", "fake.jpg"}
    manifest = json.load(open(path, encoding="utf-8"))
    names = {m["name"] for m in manifest}
    for missing in sorted(expected_names - names):
        print(f"MISSING {missing}")
        bad += 1
    for m in manifest:
        p = os.path.join(out, m["name"])
        if not os.path.exists(p) or os.path.getsize(p) != m["bytes"]:
            print(f"BYTES  {m['name']}")
            bad += 1
            continue
        if m["width"] is not None:
            with Image.open(p) as im:
                if im.size != (m["width"], m["height"]):
                    print(f"SIZE   {m['name']} {im.size}")
                    bad += 1
        if m["name"] in EXACT and m["bytes"] != EXACT[m["name"]]:
            print(f"EXACT  {m['name']} {m['bytes']}")
            bad += 1
    if open(os.path.join(out, "fake.jpg"), "rb").read() != FAKE_JPG:
        print("FAKE   fake.jpg")
        bad += 1
    print(f"checked {len(manifest)} files · {bad} problem(s)")
    return 1 if bad else 0


def main() -> int:
    here = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default=os.path.join(here, "files"))
    ap.add_argument("--check", action="store_true", help="ตรวจไฟล์ที่สร้างแล้วเท่านั้น")
    a = ap.parse_args()
    if a.check:
        return check(a.out)
    m = build(a.out)
    print(f"wrote {len(m)} files to {a.out}")
    return check(a.out)


if __name__ == "__main__":
    sys.exit(main())
