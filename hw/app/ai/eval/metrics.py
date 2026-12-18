#!/usr/bin/env python3
"""metrics.py — quality metric of PROBLEM 6 (acc_category · acc_gender · acc_colour · acc_mean).

  * M = number of rows measured · a row whose `answer` is null counts wrong in every field
  * compare case-insensitively after trimming (common.norm)
  * acc_mean = mean of the three UNROUNDED accuracies · every value reported half-up to 1 decimal

Reuses acc_scores / round1 from ai/train/common.py (same function train.py uses for val_metric), so the
validation number in val-log.csv, COMPARE.md and this script can never disagree.

Examples:
  python3 metrics.py ~/hw/results/train/val_predictions.jsonl            # one line per model found in the file
  python3 metrics.py val_predictions.jsonl --model trained --json
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

_TRAIN = Path(__file__).resolve().parents[1] / "train"
if str(_TRAIN) not in sys.path:
    sys.path.insert(0, str(_TRAIN))
import common as C  # noqa: E402

LABEL_FIELDS = C.LABEL_FIELDS
KEYS = ("acc_category", "acc_gender", "acc_colour", "acc_mean")


def accuracy(pairs) -> dict:
    """pairs = [(answer or None, truth)] -> unrounded {n, acc_category, acc_gender, acc_colour, acc_mean}."""
    return C.acc_scores(list(pairs))


def rounded(acc: dict) -> dict:
    out = {k: C.round1(acc[k]) for k in KEYS}
    out["n"] = acc["n"]
    return out


def acc_mean(pairs) -> float:
    """Main metric, rounded to 1 decimal (PROBLEM 6)."""
    return C.round1(accuracy(pairs)["acc_mean"])


def pairs_from_predictions(rows, model: str | None = None) -> list[tuple[dict | None, dict]]:
    """Rows of val_predictions.jsonl (each has `answer` and `truth`) -> pairs. Rows without truth are an error."""
    pairs = []
    for r in rows:
        if model is not None and r.get("model") != model:
            continue
        truth = r.get("truth")
        if not isinstance(truth, dict):
            raise ValueError(f"row id={r.get('id')!r} has no truth object")
        ans = r.get("answer")
        pairs.append((ans if isinstance(ans, dict) else None, truth))
    return pairs


def scores_by_model(rows) -> dict[str, dict]:
    models = sorted({r.get("model") for r in rows if r.get("model") is not None})
    return {m: rounded(accuracy(pairs_from_predictions(rows, m))) for m in models}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="acc_* of a predictions file that has `truth` (val_predictions.jsonl)")
    ap.add_argument("file", type=Path)
    ap.add_argument("--model", choices=["baseline", "trained"], help="only this model (default: every model in the file)")
    ap.add_argument("--json", action="store_true", help="print JSON")
    a = ap.parse_args(argv)
    rows = C.read_jsonl(a.file)
    res = scores_by_model(rows)
    if a.model:
        res = {a.model: res.get(a.model) or rounded(accuracy([]))}
    if a.json:
        print(json.dumps(res, ensure_ascii=False, indent=2))
    else:
        for m, s in res.items():
            print(f"{m:9s} n={s['n']:5d}  acc_category={s['acc_category']:.1f}  acc_gender={s['acc_gender']:.1f}  "
                  f"acc_colour={s['acc_colour']:.1f}  acc_mean={s['acc_mean']:.1f}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
