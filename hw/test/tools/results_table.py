#!/usr/bin/env python3
"""Playwright JSON report → one markdown row per TC id (TEST-REPORT.md · BUG-HUNT.md).

  python3 hw/test/tools/results_table.py results.json [--gif-dir ../evidence/gif]

A test whose title holds several TC ids gives one row per id; several tests with the same first id
(TC-R1-7 · TC-MOCK-3 have 2 files each) give one row: durations added, the worse result kept. Columns: TC · result · seconds · GIF · first error line.
The last line is a summary: passed / failed / skipped per TC id.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

TC = re.compile(r"TC-[A-Z]+[0-9]*-\d+")
ANSI = re.compile(r"\x1b\[[0-9;]*m")


def walk(suite: dict):
    for s in suite.get("suites", []):
        yield from walk(s)
    for spec in suite.get("specs", []):
        for t in spec.get("tests", []):
            res = t["results"][-1] if t.get("results") else {}
            err = ANSI.sub("", (res.get("error") or {}).get("message", "")).strip().splitlines()
            keep = [ln.strip() for ln in err[1:] if ln.strip().startswith(("Expected", "Received"))]
            yield spec["title"], res.get("status", t.get("status", "?")), res.get("duration", 0) / 1000, " ".join(err[:1] + keep)


def rows(report: dict) -> list[tuple[str, str, float, str, str]]:
    out = {}
    for title, status, secs, err in (r for s in report["suites"] for r in walk(s)):
        for k, tc in enumerate(TC.findall(title)):
            old = out.get(tc)
            if old is None:
                out[tc] = (tc, status, secs, err, title)
            elif k == 0:  # รหัสเดียวกันหลายเทสต์ (เช่น TC-R1-7 มี 2 ไฟล์) → รวมเวลา · เก็บผลที่แย่กว่า
                worse = (status, err) if old[1] == "passed" and status != "passed" else (old[1], old[3])
                out[tc] = (tc, worse[0], old[2] + secs, worse[1], old[4])
    key = lambda r: [int(x) if x.isdigit() else x for x in re.split(r"(\d+)", r[0])]  # noqa: E731
    return sorted(out.values(), key=key)


def main() -> int:
    report = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    gif = sys.argv[sys.argv.index("--gif-dir") + 1] if "--gif-dir" in sys.argv else None
    rs = rows(report)
    mark = {"passed": "✅ ผ่าน", "failed": "❌ ไม่ผ่าน", "timedOut": "❌ หมดเวลา", "skipped": "⏭ ข้าม", "interrupted": "❌ ถูกหยุด"}
    print("| TC | ผล | วินาที | GIF | ข้อความแรกของ error |\n|---|---|---|---|---|")
    for tc, st, secs, err, _ in rs:
        g = f"[GIF]({gif}/{tc}.gif)" if gif else ""
        print(f"| {tc} | {mark.get(st, st)} | {secs:.1f} | {g} | {err[:220].replace('|', '/')} |")
    n = {s: sum(1 for r in rs if r[1] == s) for s in ("passed", "failed", "timedOut", "skipped")}
    print(f"\nรวม {len(rs)} TC · ผ่าน {n['passed']} · ไม่ผ่าน {n['failed'] + n['timedOut']} · ข้าม {n['skipped']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
