#!/usr/bin/env python3
"""prompt.py — builds the ONE prompt used everywhere (FR-14 · DESIGN 5.1):
Baseline · trained model · Serving benchmark · web Dispatcher · train.py.

Reads   <results>/train/labels.json  (values seen in train rows 1,000–8,999 only)
Writes  <results>/train/prompt.md            human-readable + machine-parsable (BEGIN/END markers)
        <results>/train/system_prompt.txt    the exact system prompt string (for PROMPT_FILE / run_eval.py)

Library use (train.py, eval):
    from prompt import load_system_prompt, build_messages, format_target, USER_TEXT
    system = load_system_prompt(".../prompt.md")       # or system_prompt.txt

The prompt only uses the label lists, never validation answers or hidden-set data (K6).

Examples:
  python3 prompt.py --dry-run          # print prompt.md built from built-in sample labels, writes nothing
  python3 prompt.py                    # labels.json -> prompt.md + system_prompt.txt
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import common as C  # noqa: E402

USER_TEXT = C.USER_TEXT
BEGIN = "<!-- BEGIN SYSTEM PROMPT -->"
END = "<!-- END SYSTEM PROMPT -->"

SAMPLE_LABELS = {  # dry-run only
    "category": ["Accessories", "Apparel", "Footwear", "Free Items", "Personal Care", "Sporting Goods"],
    "gender": ["Boys", "Girls", "Men", "Unisex", "Women"],
    "colour": ["Black", "Blue", "Brown", "Green", "Grey", "Navy Blue", "Pink", "Red", "White"],
}


def build_system_prompt(labels: dict) -> str:
    for k in C.LABEL_FIELDS:
        if not labels.get(k):
            raise ValueError(f"labels.json has no values for {k!r}")

    def lst(k):
        return ", ".join(labels[k])

    return (
        "You are ShopSnap, a product-labelling assistant for an online fashion marketplace.\n"
        "Look at the product photo and reply with exactly one JSON object and nothing else "
        "(no markdown, no code fence, no extra text), with the keys in this order:\n"
        '{"category": "...", "gender": "...", "colour": "...", "description": "..."}\n'
        "\n"
        "Rules:\n"
        f"- category: exactly one of: {lst('category')}\n"
        f"- gender: exactly one of: {lst('gender')}\n"
        f"- colour: exactly one of: {lst('colour')}\n"
        "- description: one short English sentence naming the product "
        "(brand-style name, gender, colour and product type), 20 to 200 characters.\n"
        "- Copy category, gender and colour exactly as written in the lists.\n"
        "- Do not add other keys and do not output any confidence score."
    )


def build_messages(system_prompt: str, image_url: str | None = None, user_text: str = USER_TEXT) -> list[dict]:
    """OpenAI/vLLM message list (DESIGN 5.1). image_url=None -> HF processor placeholder {"type": "image"}."""
    img = {"type": "image"} if image_url is None else {"type": "image_url", "image_url": {"url": image_url}}
    return [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": [img, {"type": "text", "text": user_text}]},
    ]


def format_target(category: str, gender: str, colour: str, description: str) -> str:
    """Assistant answer used as the training target (key order fixed, like PROBLEM 4)."""
    return json.dumps({"category": category.strip(), "gender": gender.strip(), "colour": colour.strip(),
                       "description": " ".join(description.split())}, ensure_ascii=False)


def load_system_prompt(path: str | Path) -> str:
    """Accepts prompt.md (text between BEGIN/END markers, inside a ```text fence) or a plain .txt."""
    text = Path(path).read_text(encoding="utf-8")
    if BEGIN not in text:
        return text.strip("\n")
    body = text.split(BEGIN, 1)[1].split(END, 1)[0].strip("\n")
    lines = body.splitlines()
    if lines and lines[0].startswith("```"):
        lines = lines[1:]
    if lines and lines[-1].startswith("```"):
        lines = lines[:-1]
    return "\n".join(lines)


def render_prompt_md(system_prompt: str, labels: dict, labels_sha: str, tag: str) -> str:
    example = format_target("Apparel", "Men", "Navy Blue", "Turtle Check Men Navy Blue Shirt")
    body = {
        "model": "trained",
        "messages": [
            {"role": "system", "content": "<system prompt ข้างบน>"},
            {"role": "user", "content": [
                {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64,<ภาพที่ขยายแล้ว>"}},
                {"type": "text", "text": USER_TEXT}]},
        ],
        "temperature": 0, "max_tokens": C.MAX_TOKENS, "logprobs": True, "top_logprobs": 1, "stream": False,
    }
    return "\n".join([
        "# prompt.md · ShopSnap",
        "",
        f"- **tag:** `{tag}` · สร้างโดย `ai/train/prompt.py` จาก `labels.json` (sha256 `{labels_sha}`)",
        f"- ค่าที่ตอบได้: category {len(labels['category'])} ค่า · gender {len(labels['gender'])} ค่า · "
        f"colour {len(labels['colour'])} ค่า (พบในแถว train 1,000–8,999 เท่านั้น)",
        "- ชุดเดียวที่ใช้ทั้ง Baseline · โมเดลที่เทรน (`train.py`) · Serving benchmark · Dispatcher ของเว็บ",
        "- ไม่ได้ปรับ prompt จากผลบนชุดวัดผลลับหรือแถวที่ห้าม (K6)",
        "",
        "## 1. System prompt",
        "",
        "ข้อความระหว่างเครื่องหมาย BEGIN/END คือ system prompt ทั้งก้อน (สำเนาเดียวกันใน `system_prompt.txt`)",
        "",
        BEGIN,
        "```text",
        system_prompt,
        "```",
        END,
        "",
        "## 2. User message",
        "",
        "1. `image_url`: `data:image/jpeg;base64,<ภาพ>` — ขยายด้านยาวเป็น `image_size` (ค่าใน `train-config.json`) "
        "คงสัดส่วน ด้านสั้น = ⌊ด้านสั้น × image_size ÷ ด้านยาว + 0.5⌋ · bicubic · เข้ารหัส JPEG quality 95 "
        "ที่ฝั่งผู้เรียกทุกที่ (เว็บ `lib/image.ts` · `run_eval.py` · `loadgen.py` · `train.py`)",
        f"2. `text`: `{USER_TEXT}`",
        "",
        "## 3. Body ของคำขอ (DESIGN 5.1)",
        "",
        "```json",
        json.dumps(body, ensure_ascii=False, indent=2),
        "```",
        "",
        "`model` = `trained` (LoRA) หรือ `Qwen/Qwen3-VL-2B-Instruct` (Baseline) · loadgen ใช้ `stream: true`",
        "",
        "## 4. คำตอบที่คาด (รูปแบบเดียวกับ target ตอนเทรน)",
        "",
        "```json",
        example,
        "```",
        "",
        "ตอนเทรน: `category` ← `masterCategory` · `gender` ← `gender` · `colour` ← `baseColour` · "
        "`description` ← `productDisplayName` · โมเดลไม่พิมพ์ตัวเลขความมั่นใจเอง (`conf_pct` คิดจาก logprobs ของ token ค่า `category`)",
        "",
    ])


def parse_args(argv=None):
    ap = argparse.ArgumentParser(description="labels.json -> prompt.md + system_prompt.txt (one prompt for all)",
                                 formatter_class=argparse.RawDescriptionHelpFormatter,
                                 epilog=__doc__.split("Examples:")[1])
    ap.add_argument("--results", type=C.expand, default=None, help="results root (default $HW_RESULTS or ~/hw/results)")
    ap.add_argument("--labels", type=C.expand, default=None, help="labels.json (default <results>/train/labels.json)")
    ap.add_argument("--out", type=C.expand, default=None, help="prompt.md path (default <results>/train/prompt.md)")
    ap.add_argument("--dry-run", action="store_true",
                    help="no GPU/network: use labels.json if present else built-in sample labels; print prompt.md, write nothing")
    return ap.parse_args(argv)


def main(argv=None) -> int:
    a = parse_args(argv)
    try:
        _seed, tag, warns = C.resolve_seed_tag(dry_run=a.dry_run)
    except C.EnvError as e:
        C.eprint(f"[prompt] {e}")
        return 2
    for w in warns:
        C.eprint(f"[prompt] warning: {w}")
    results = a.results or C.default_results()
    labels_path = a.labels or results / "train" / "labels.json"
    out = a.out or results / "train" / "prompt.md"

    if labels_path.exists():
        raw = labels_path.read_bytes()
        labels = json.loads(raw)
        labels_sha = C.sha256_bytes(raw)
    elif a.dry_run:
        labels = SAMPLE_LABELS
        labels_sha = "dry-run-sample"
        C.eprint(f"[prompt] {labels_path} not found -> dry-run sample labels")
    else:
        C.eprint(f"[prompt] {labels_path} not found; run prepare_data.py first")
        return 1

    system = build_system_prompt(labels)
    md = render_prompt_md(system, labels, labels_sha, tag)
    assert load_system_prompt_from_text(md) == system, "prompt.md round-trip failed"
    if a.dry_run:
        print(md)
        C.eprint(f"[prompt] dry-run: would write {out} and {out.with_name('system_prompt.txt')} "
                 f"({len(system)} chars system prompt)")
        return 0
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(md, encoding="utf-8")
    out.with_name("system_prompt.txt").write_text(system, encoding="utf-8")
    print(f"[prompt] wrote {out} (sha256 {C.sha256_file(out)})")
    print(f"[prompt] wrote {out.with_name('system_prompt.txt')} ({len(system)} chars)")
    return 0


def load_system_prompt_from_text(md: str) -> str:
    import tempfile
    with tempfile.NamedTemporaryFile("w", suffix=".md", delete=False, encoding="utf-8") as f:
        f.write(md)
    try:
        return load_system_prompt(f.name)
    finally:
        Path(f.name).unlink(missing_ok=True)


if __name__ == "__main__":
    sys.exit(main())
