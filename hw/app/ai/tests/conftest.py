"""Make ai/eval, ai/loadgen and ai/train importable as top-level modules (the scripts do the same)."""
import sys
from pathlib import Path

AI = Path(__file__).resolve().parents[1]
APP = AI.parent
for sub in ("train", "eval", "loadgen"):
    p = str(AI / sub)
    if p not in sys.path:
        sys.path.insert(0, p)
