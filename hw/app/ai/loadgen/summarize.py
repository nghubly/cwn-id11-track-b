#!/usr/bin/env python3
"""summarize.py — loadgen_raw.jsonl (+ failover_timeline.json) -> summary.json (central "การวัด Serving" · NFR-01 · NFR-03).

Definitions (the ones hw_checker uses, computed from loadgen_raw.jsonl only):
  * counted requests of a level = t_start in [level_start + 10 s, level_start + 70 s)
  * error = HTTP != 200 · timeout · stream broken before [DONE] · completion_tokens < 2 (or an `error` string)
  * error_rate_pct = counted errors / counted * 100 · pass needs error rate < 1 %
  * ttft_ms = t_first - t_start · speed_tps = (completion_tokens - 1) / max(t_end - t_first, 0.001) (seconds)
  * percentiles nearest-rank over counted successful requests: xs sorted, p(q) = xs[ceil(q * len) - 1]
  * NFR-01 pass = p95(ttft_ms) <= 2000 and p5(speed_tps) >= 15.0 and error rate < 1 %
  * throughput_rps = counted successes / 60 · tokens_per_s = sum(completion_tokens of counted successes) / 60
  * capacity = largest N whose FIRST run passed (0 if none) · N_f = max(1, floor(capacity_c3 * 0.5))
  * failover: errors by t_start in [0,30) · [30,40) · [40,90) from t0; a request that started before 30 s
    but had not finished when the upstream was stopped belongs to [30,40); pass = errors in [40,90) == 0;
    stream_broken counted separately per window.

Everything above is a pure function (unit-tested in ai/tests); only main() reads/writes files.

Examples:
  python3 summarize.py                                  # ~/hw/results/serving/{loadgen_raw.jsonl,failover_timeline.json} -> summary.json
  python3 summarize.py --raw loadgen_raw.jsonl --out /tmp/summary.json --print
"""
from __future__ import annotations

import argparse
import datetime as _dt
import gzip
import json
import math
import os
import sys
from pathlib import Path

WARMUP_S = 10.0
MEASURE_S = 60.0
FAILOVER_S = 90.0
FAILOVER_STOP_S = 30.0
FAILOVER_WINDOWS = ((0.0, 30.0, "0_30"), (30.0, 40.0, "30_40"), (40.0, 90.0, "40_90"))
LEVELS = (1, 2, 4, 8, 16, 32, 64, 128, 256, 512)
CONFIGS = ("c1", "c2", "c3")
SLO = {"ttft_p95_ms_max": 2000.0, "speed_p5_tps_min": 15.0, "error_rate_pct_lt": 1.0}


# ---------------------------------------------------------------- time
def parse_iso(s) -> float | None:
    """'2026-12-20T08:15:30.123Z' -> epoch seconds (float). None stays None."""
    if s is None or s == "":
        return None
    if isinstance(s, (int, float)):
        return float(s)
    txt = str(s).strip()
    if txt.endswith("Z"):
        txt = txt[:-1] + "+00:00"
    d = _dt.datetime.fromisoformat(txt)
    if d.tzinfo is None:
        d = d.replace(tzinfo=_dt.timezone.utc)
    return d.timestamp()


# ---------------------------------------------------------------- per request
def percentile_nearest(xs, q: float):
    """Nearest-rank: sorted xs, xs[ceil(q * len) - 1]. Empty -> None."""
    v = sorted(xs)
    if not v:
        return None
    k = max(1, math.ceil(q * len(v)))   # literal formula (exact for q = 0.95 / 0.05 up to 100k values)
    return v[min(k, len(v)) - 1]


def ttft_ms(rec: dict) -> float | None:
    a, b = parse_iso(rec.get("t_start")), parse_iso(rec.get("t_first"))
    if a is None or b is None:
        return None
    return (b - a) * 1000.0


def speed_tps(rec: dict) -> float | None:
    f, e, ct = parse_iso(rec.get("t_first")), parse_iso(rec.get("t_end")), rec.get("completion_tokens")
    if f is None or e is None or not isinstance(ct, (int, float)) or isinstance(ct, bool):
        return None
    return (ct - 1) / max(e - f, 0.001)


def is_error(rec: dict) -> bool:
    if rec.get("status") != 200 or rec.get("error"):
        return True
    if rec.get("stream_broken"):
        return True
    ct = rec.get("completion_tokens")
    if not isinstance(ct, (int, float)) or isinstance(ct, bool) or ct < 2:
        return True
    return rec.get("t_first") is None or rec.get("t_end") is None


# ---------------------------------------------------------------- per level
def counted(records, level_start: float, warmup: float = WARMUP_S, measure: float = MEASURE_S) -> list[dict]:
    lo, hi = level_start + warmup, level_start + warmup + measure
    out = []
    for r in records:
        t = parse_iso(r.get("t_start"))
        if t is not None and lo <= t < hi:
            out.append(r)
    return out


def slo_pass(requests: int, errors: int, ttft_p95, speed_p5, slo: dict = SLO) -> bool:
    if requests <= 0 or ttft_p95 is None or speed_p5 is None:
        return False
    # error rate < 1 % compared without float error: errors * 100 < requests * limit
    err_ok = errors * 100 < requests * slo["error_rate_pct_lt"]
    return err_ok and ttft_p95 <= slo["ttft_p95_ms_max"] and speed_p5 >= slo["speed_p5_tps_min"]


def level_stats(records, level_start, warmup: float = WARMUP_S, measure: float = MEASURE_S, slo: dict = SLO) -> dict:
    """records of ONE (config, n, run). level_start: epoch seconds or ISO string."""
    ls = parse_iso(level_start)
    rs = counted(records, ls, warmup, measure)
    ok = [r for r in rs if not is_error(r)]
    errors = len(rs) - len(ok)
    ttfts = [ttft_ms(r) for r in ok]
    speeds = [speed_tps(r) for r in ok]
    p95 = percentile_nearest(ttfts, 0.95)
    p5 = percentile_nearest(speeds, 0.05)
    tokens = sum(r["completion_tokens"] for r in ok)
    return {
        "requests": len(rs),
        "errors": errors,
        "error_rate_pct": round(errors * 100.0 / len(rs), 4) if rs else 0.0,
        "throughput_rps": round(len(ok) / measure, 4),
        "ttft_p95_ms": None if p95 is None else round(p95, 3),
        "speed_p5_tps": None if p5 is None else round(p5, 4),
        "tokens_per_s": round(tokens / measure, 4),
        "pass": slo_pass(len(rs), errors, p95, p5, slo),
    }


def capacity(levels) -> int:
    """levels = [{n, run, pass}] -> largest n whose first run passed, 0 if none."""
    first = [lv for lv in levels if lv.get("run", 1) == 1]
    passed = [lv["n"] for lv in first if lv.get("pass")]
    return max(passed) if passed else 0


def failover_users(capacity_c3: int) -> int:
    """N_f = max(1, floor(capacity_c3 * 0.5))."""
    return max(1, math.floor(capacity_c3 * 0.5))


def should_stop(passes) -> bool:
    """Stop rule: stop after 2 consecutive failing levels."""
    p = list(passes)
    return len(p) >= 2 and not p[-1] and not p[-2]


def next_run(records, config: str, n: int) -> int:
    runs = [r.get("run", 1) for r in records if r.get("config") == config and r.get("n") == n]
    return (max(runs) + 1) if runs else 1


# ---------------------------------------------------------------- failover
def failover_window(rec: dict, t0: float, stop: float | None) -> str | None:
    ts = parse_iso(rec.get("t_start"))
    if ts is None:
        return None
    rel = ts - t0
    if rel < 0 or rel >= FAILOVER_S:
        return None
    if rel < FAILOVER_STOP_S:
        if stop is not None:
            te = parse_iso(rec.get("t_end"))
            if te is None or te > stop:
                return "30_40"
        return "0_30"
    return "30_40" if rel < 40.0 else "40_90"


def failover_stats(records, t0, stop=None, n_users: int | None = None) -> dict:
    t0 = parse_iso(t0)
    stop = parse_iso(stop)
    out = {"n_users": n_users, "requests": 0}
    for _, _, key in FAILOVER_WINDOWS:
        out[f"errors_{key}"] = 0
        out[f"stream_broken_{key}"] = 0
        out[f"requests_{key}"] = 0
    for r in records:
        w = failover_window(r, t0, stop)
        if w is None:
            continue
        out["requests"] += 1
        out[f"requests_{w}"] += 1
        if is_error(r):
            out[f"errors_{w}"] += 1
        if r.get("stream_broken"):
            out[f"stream_broken_{w}"] += 1
    if n_users is None:
        users = {r.get("user") for r in records if r.get("user") is not None}
        out["n_users"] = len(users) or None
    out["pass"] = out["errors_40_90"] == 0
    return out


# ---------------------------------------------------------------- whole file
def group_levels(records) -> dict:
    """{(config, n, run): [records]} for c1/c2/c3 (and anything else except failover)."""
    g: dict = {}
    for r in records:
        if r.get("config") == "failover":
            continue
        g.setdefault((r.get("config"), r.get("n"), r.get("run", 1)), []).append(r)
    return g


def summarize(records, timeline: dict | None = None, warmup: float = WARMUP_S, measure: float = MEASURE_S,
              slo: dict = SLO) -> dict:
    summary: dict = {"slo": dict(slo), "warmup_s": warmup, "measure_s": measure}
    groups = group_levels(records)
    for cfg in CONFIGS:
        levels = []
        for (c, n, run), rs in sorted(groups.items(), key=lambda kv: (kv[0][1], kv[0][2])):
            if c != cfg:
                continue
            starts = [parse_iso(r.get("level_start")) for r in rs if r.get("level_start")]
            ls = min(starts) if starts else min(parse_iso(r["t_start"]) for r in rs)
            st = level_stats(rs, ls, warmup, measure, slo)
            levels.append({"n": n, "run": run, **st})
        summary[cfg] = {"capacity": capacity(levels), "levels": levels}
    summary["failover_n_users_expected"] = failover_users(summary["c3"]["capacity"])

    fo = [r for r in records if r.get("config") == "failover"]
    if fo:
        t0 = parse_iso(timeline.get("t0_utc")) if timeline else None
        if t0 is not None:
            sel = [r for r in fo if r.get("level_start") is None or abs(parse_iso(r["level_start"]) - t0) < 0.0015]
            sel = sel or fo
        else:
            first_run = min(r.get("run", 1) for r in fo)
            sel = [r for r in fo if r.get("run", 1) == first_run]
            starts = [parse_iso(r.get("level_start")) for r in sel if r.get("level_start")]
            t0 = min(starts) if starts else min(parse_iso(r["t_start"]) for r in sel)
        stop = parse_iso(timeline.get("stop_utc")) if timeline else None
        n_users = timeline.get("n_users") if timeline else None
        if n_users is None:
            ns = {r.get("n") for r in sel if r.get("n") is not None}
            n_users = ns.pop() if len(ns) == 1 else None
        summary["failover"] = failover_stats(sel, t0, stop if stop is not None else t0 + FAILOVER_STOP_S, n_users)
    else:
        summary["failover"] = None
    return summary


def read_raw(path: Path) -> list[dict]:
    p = Path(path)
    if not p.exists() and Path(str(p) + ".gz").exists():
        p = Path(str(p) + ".gz")
    opener = gzip.open if p.suffix == ".gz" else open
    out = []
    with opener(p, "rt", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                out.append(json.loads(line))
    return out


def default_serving_dir() -> Path:
    return Path(os.path.expandvars(os.path.expanduser(os.environ.get("HW_RESULTS", "~/hw/results")))) / "serving"


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="loadgen_raw.jsonl -> summary.json")
    d = default_serving_dir()
    ap.add_argument("--raw", type=Path, default=d / "loadgen_raw.jsonl")
    ap.add_argument("--timeline", type=Path, default=d / "failover_timeline.json")
    ap.add_argument("--out", type=Path, default=d / "summary.json")
    ap.add_argument("--warmup", type=float, default=WARMUP_S, help="seconds (protocol: 10)")
    ap.add_argument("--measure", type=float, default=MEASURE_S, help="seconds (protocol: 60)")
    ap.add_argument("--print", action="store_true", help="also print the summary")
    a = ap.parse_args(argv)
    records = read_raw(a.raw)
    timeline = json.loads(a.timeline.read_text(encoding="utf-8")) if a.timeline.is_file() else None
    s = summarize(records, timeline, a.warmup, a.measure)
    a.out.parent.mkdir(parents=True, exist_ok=True)
    a.out.write_text(json.dumps(s, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for cfg in CONFIGS:
        lv = s[cfg]["levels"]
        print(f"[summary] {cfg}: capacity={s[cfg]['capacity']} levels={len(lv)}")
        for x in lv:
            print(f"    n={x['n']:4d} run={x['run']} req={x['requests']:6d} err%={x['error_rate_pct']:.3f} "
                  f"ttft_p95={x['ttft_p95_ms']} speed_p5={x['speed_p5_tps']} pass={x['pass']}")
    if s["failover"]:
        f = s["failover"]
        print(f"[summary] failover n_users={f['n_users']} errors 0-30/30-40/40-90 = "
              f"{f['errors_0_30']}/{f['errors_30_40']}/{f['errors_40_90']} pass={f['pass']}")
    print(f"[summary] wrote {a.out}")
    if a.print:
        print(json.dumps(s, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
