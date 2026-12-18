"""cluster.sh stops a vLLM as a whole process group (EngineCore child included).

kill-gpu (failover, README: stop at second 30 ±2 s) must not wait for a drain; stop-gpu may.
Uses a fake vLLM that ignores SIGTERM for a while and starts a child, like vLLM's EngineCore.
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

CLUSTER = Path(__file__).resolve().parents[1] / "serve" / "cluster.sh"

pytestmark = pytest.mark.skipif(
    sys.platform == "win32" or not shutil.which("bash") or not shutil.which("setsid"),
    reason="needs bash + setsid (Linux GPU host / test container)",
)

FAKE_VLLM = """#!/bin/bash
bash -c 'exec -a fake_engine_core_{tag} sleep 300' &
trap 'sleep 6; exit 0' TERM
while true; do sleep 0.1; done
"""


def _env(tmp: Path, tag: str) -> dict[str, str]:
    fake = tmp / "vllm"
    fake.write_text(FAKE_VLLM.replace("{tag}", tag))
    fake.chmod(0o755)
    (tmp / "adapter").mkdir(exist_ok=True)
    return {**os.environ, "VLLM_BIN": str(fake), "ADAPTER_DIR": str(tmp / "adapter"), "MAX_LORA_RANK": "8",
            "RESULTS_DIR": str(tmp / "res"), "PID_DIR": str(tmp / "pid"), "NGINX_CONF_DIR": str(tmp / "none")}


def _alive(tag: str) -> int:
    r = subprocess.run(["pgrep", "-f", f"fake_engine_core_{tag}"], capture_output=True, text=True)
    return len(r.stdout.split())


def _start(tmp: Path, tag: str) -> dict[str, str]:
    env = _env(tmp, tag)
    subprocess.run(["bash", str(CLUSTER), "c3"], env=env, check=True, capture_output=True)
    for _ in range(50):
        if _alive(tag) == 2:
            break
        time.sleep(0.1)
    assert _alive(tag) == 2, "both fake vLLMs should have started their EngineCore child"
    return env


def test_kill_gpu_kills_group_at_once(tmp_path: Path) -> None:
    tag = f"k{os.getpid()}"
    env = _start(tmp_path, tag)
    try:
        t = time.monotonic()
        subprocess.run(["bash", str(CLUSTER), "kill-gpu", "1"], env=env, check=True, capture_output=True)
        took = time.monotonic() - t
        assert took < 2.0, f"kill-gpu waited {took:.1f} s (README allows ±2 s around second 30)"
        assert _alive(tag) == 1, "GPU 1's EngineCore child must be gone, GPU 0's must stay"
        assert not (tmp_path / "pid" / "gpu-1.pid").exists()
    finally:
        subprocess.run(["bash", str(CLUSTER), "kill-gpu", "0"], env=env, capture_output=True)
    assert _alive(tag) == 0


def test_stop_gpu_drains_then_removes_group(tmp_path: Path) -> None:
    tag = f"s{os.getpid()}"
    env = _start(tmp_path, tag)
    try:
        t = time.monotonic()
        subprocess.run(["bash", str(CLUSTER), "stop-gpu", "0"], env=env, check=True, capture_output=True)
        took = time.monotonic() - t
        assert 4.0 < took < 12.0, f"stop-gpu should let the TERM handler drain (~6 s), took {took:.1f} s"
        assert _alive(tag) == 1
    finally:
        subprocess.run(["bash", str(CLUSTER), "kill-gpu", "1"], env=env, capture_output=True)
    assert _alive(tag) == 0
