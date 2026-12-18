import os
import sys
from pathlib import Path

os.environ["MOCK_DELAY_MS"] = "0"
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
