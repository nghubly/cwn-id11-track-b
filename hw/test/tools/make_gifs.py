#!/usr/bin/env python3
"""Turn the Playwright videos of every test into evidence/gif/TC-<id>.gif (README D4 · caps per file).

  E2E_VIDEO_DIR=/tmp/ss-video npx playwright test          # spec writes <dir>/_manifest/*.json
  python3 hw/test/tools/make_gifs.py /tmp/ss-video hw/evidence/gif

Per test: its session videos + the result card, joined in order, sped up to fit <= 20 s, 10 fps, 960 px wide,
96-colour palette without dithering (UI screens are flat colours; dithering turns VP8 noise into GIF bytes).
Every frame is kept (no frame dropping, so short status changes stay visible). Over 3 MB → 64, then 32 colours.
A test whose title holds several TC ids writes the same GIF under each id; an id already written by a test
where it is the first id is not overwritten (a later test that only mentions it does not win).
ffmpeg: $FFMPEG, else imageio-ffmpeg's bundled binary, else `ffmpeg` on PATH.

One video (GPU scenes · e2e/gpu-scenes.mjs), optionally cut to [SS, SS+T) seconds before the same caps:
  python3 hw/test/tools/make_gifs.py --one <video.webm> <out.gif> [--ss SS] [--t T]
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

MAX_S, MAX_BYTES, TOTAL_MAX = 20.0, 3 * 1024 * 1024, 90 * 1024 * 1024
FPS, COLOURS = 10, (96, 64, 32)


def ffmpeg_exe() -> str:
    if os.environ.get("FFMPEG"):
        return os.environ["FFMPEG"]
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except ImportError:
        return shutil.which("ffmpeg") or sys.exit("need ffmpeg (pip install imageio-ffmpeg)")


def duration(ff: str, video: str) -> float:
    """Seconds, from ffmpeg's own decode (works for Playwright webm without a duration header)."""
    out = subprocess.run([ff, "-i", video, "-f", "null", "-"], capture_output=True, text=True).stderr
    t = 0.0
    for line in out.splitlines():
        if "time=" in line:
            hms = line.split("time=")[-1].split()[0]
            try:
                h, m, s = hms.split(":")
                t = int(h) * 3600 + int(m) * 60 + float(s)
            except ValueError:
                pass
    return t


def build(ff: str, videos: list[str], out: Path, ss: float | None = None, t: float | None = None) -> tuple[int, float]:
    """ss / t cut every input to [ss, ss + t) seconds (used with one video)."""
    cut = (["-ss", f"{ss:.3f}"] if ss is not None else []) + (["-t", f"{t:.3f}"] if t is not None else [])
    total = 0.0
    for v in videos:
        d = max(0.0, duration(ff, v) - (ss or 0.0))
        total += min(d, t) if t is not None else d
    total = total or 1.0
    speed = min(1.0, (MAX_S - 0.5) / total)
    for colors in COLOURS:
        inputs = sum(([*cut, "-i", v] for v in videos), [])
        parts = "".join(f"[{i}:v]scale=1280:720,setsar=1,fps=25[v{i}];" for i in range(len(videos)))
        chain = (f"{parts}{''.join(f'[v{i}]' for i in range(len(videos)))}concat=n={len(videos)}:v=1:a=0,"
                 f"setpts=PTS*{speed:.5f},fps={FPS},scale=960:-1:flags=lanczos,split[a][b];"
                 f"[a]palettegen=max_colors={colors}:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle")
        subprocess.run([ff, "-y", "-loglevel", "error", *inputs, "-filter_complex", chain, "-loop", "0", str(out)], check=True)
        if out.stat().st_size <= MAX_BYTES:
            break
    return out.stat().st_size, total * speed


def main_one(argv: list[str]) -> int:
    import argparse
    ap = argparse.ArgumentParser(prog="make_gifs.py --one")
    ap.add_argument("video")
    ap.add_argument("out")
    ap.add_argument("--ss", type=float)
    ap.add_argument("--t", type=float)
    a = ap.parse_args(argv)
    out = Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    size, secs = build(ffmpeg_exe(), [a.video], out, a.ss, a.t)
    print(f"{out.name}\t{size / 1024:.0f} KB\t{secs:.1f} s")
    return 0 if size <= MAX_BYTES else 1


def main() -> int:
    if sys.argv[1:2] == ["--one"]:
        return main_one(sys.argv[2:])
    vdir, gdir = Path(sys.argv[1]), Path(sys.argv[2])
    gdir.mkdir(parents=True, exist_ok=True)
    ff = ffmpeg_exe()
    primary: set[str] = set()
    rows = []
    for mf in sorted((vdir / "_manifest").glob("*.json")):
        m = json.loads(mf.read_text(encoding="utf-8"))
        vids = [v for v in m["videos"] if Path(v).exists()]
        if not m["ids"] or not vids:
            continue
        tmp = gdir / f".{mf.stem}.gif"
        size, secs = build(ff, vids, tmp)
        for k, tc in enumerate(m["ids"]):
            target = gdir / f"{tc}.gif"
            if k > 0 and tc in primary:
                continue
            shutil.copyfile(tmp, target)
            if k == 0:
                primary.add(tc)
            rows.append((tc, m["status"], size, secs))
        tmp.unlink()
    total = sum(p.stat().st_size for p in gdir.glob("TC-*.gif"))
    for tc, st, size, secs in sorted(rows):
        print(f"{tc}\t{st}\t{size / 1024:.0f} KB\t{secs:.1f} s")
    print(f"{len({r[0] for r in rows})} GIF · รวม {total / 1024 / 1024:.1f} MB (เพดาน 90 MB) · ใหญ่สุด {max((r[2] for r in rows), default=0) / 1024:.0f} KB")
    return 0 if total <= TOTAL_MAX and all(r[2] <= MAX_BYTES for r in rows) else 1


if __name__ == "__main__":
    raise SystemExit(main())
