#!/usr/bin/env python3
"""Live Training Dashboard feed (FR-16) - runs on the rented GPU machine.

Serves on 127.0.0.1 only; open it from your own machine through an SSH tunnel:

    ssh -N -L 8765:127.0.0.1:8765 -p <port> root@<vast-host>     # then http://127.0.0.1:8765/

Routes
  GET /            index.html (the file next to this script)
  GET /vast.jpg    latest blurred Vast.ai screenshot uploaded by capture.mjs (last *complete* JPEG,
                   so a half-uploaded file is never shown)
  GET /api/state   JSON snapshot: ts_utc, phase, nonce/tag, evidence commit, nvidia-smi, train and
                   val logs, eval counts, vast.jpg metadata

Python 3 stdlib only. Log files are read incrementally (only appended bytes are read on each
poll); an unterminated last line is ignored until it is complete (or the file has been quiet for
1 s and the line parses). Replaced or truncated files are re-read from the start.

Examples:
  python3 feed.py --dry-run --once | python3 -m json.tool      # synthetic data, print one state
  python3 feed.py --dry-run                                     # serve synthetic, growing logs
  NONCE=... HW_TAG=hw-11b-xxxxxx python3 feed.py                # real run on the GPU machine
  python3 feed.py --once                                        # print the real state once
"""
from __future__ import annotations

import argparse
import csv
import ipaddress
import json
import math
import os
import random
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
from collections import Counter
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent

TRAIN_COLS = ("tag", "ts_utc", "step", "epoch", "train_loss", "lr", "gpu_mem_mb")
VAL_COLS = ("tag", "ts_utc", "epoch", "step", "val_loss", "val_metric")
TRAIN_SERIES = ("step", "epoch", "train_loss")          # columns sent as chart points
VAL_SERIES = ("epoch", "step", "val_loss", "val_metric")
GPU_QUERY = "index,name,utilization.gpu,memory.used,memory.total,power.draw,temperature.gpu"
GPU_FIELDS = ("index", "name", "util", "mem_used", "mem_total", "power", "temp")

MAX_POINTS = 600          # train points per /api/state (the last row is always kept)
GPU_CACHE_S = 1.5         # nvidia-smi is run at most once per this many seconds
COMMIT_CACHE_S = 10.0     # git rev-parse is run at most once per this many seconds
SETTLE_S = 1.0            # an unterminated last line may count once the file is this quiet
MAX_VAST_BYTES = 10 * 1024 * 1024

# (key, label, path under --results, which total applies)
EVAL_FILES = (
    ("baseline", "baseline", "quality/baseline_predictions.jsonl", "quality"),
    ("trained", "trained", "quality/predictions.jsonl", "quality"),
    ("val", "validation", "train/val_predictions.jsonl", "val"),
)


# ---------------------------------------------------------------- small helpers
def expand(p: str | os.PathLike) -> Path:
    return Path(os.path.expandvars(os.path.expanduser(str(p))))


def iso(t: float) -> str:
    d = datetime.fromtimestamp(t, timezone.utc)
    return d.strftime("%Y-%m-%dT%H:%M:%S.") + f"{d.microsecond // 1000:03d}Z"


def num(s) -> float | None:
    """float(s) or None for blanks, '[N/A]', nan, inf - keeps the JSON valid for browsers."""
    try:
        v = float(s)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) else None


def downsample_idx(n: int, k: int = MAX_POINTS) -> list[int]:
    """Evenly spaced indices into n items, at most k, always including the first and last."""
    if n <= k:
        return list(range(n))
    return sorted({round(i * (n - 1) / (k - 1)) for i in range(k)})


# ---------------------------------------------------------------- incremental file reading
class TailReader:
    """Reads the complete lines appended to a file since the previous poll.

    Only new bytes are read. The trailing fragment without a newline is held in ``pending`` (the
    writer may still be writing it). A replaced (new inode) or shrunk file restarts from 0."""

    def __init__(self, path: Path):
        self.path = path
        self.ident: tuple[int, int] | None = None
        self.offset = 0
        self.pending = b""
        self.exists = False
        self.mtime: float | None = None

    def poll(self) -> tuple[bool, list[str]]:
        """Return (restarted_from_zero, new complete non-empty lines)."""
        try:
            st = self.path.stat()
        except OSError:
            restarted = self.exists
            self.ident, self.offset, self.pending = None, 0, b""
            self.exists, self.mtime = False, None
            return restarted, []
        restarted = False
        ident = (st.st_dev, st.st_ino)
        if ident != self.ident or st.st_size < self.offset:
            self.ident, self.offset, self.pending = ident, 0, b""
            restarted = True
        self.exists, self.mtime = True, st.st_mtime
        if st.st_size == self.offset:
            return restarted, []
        with open(self.path, "rb") as f:
            f.seek(self.offset)
            data = f.read(st.st_size - self.offset)
        self.offset += len(data)
        parts = (self.pending + data).split(b"\n")
        self.pending = parts.pop()
        lines = [p.decode("utf-8", "replace").rstrip("\r") for p in parts]
        return restarted, [ln for ln in lines if ln.strip()]

    def settled_tail(self, now: float) -> str | None:
        """The unterminated last line once the file has not changed for SETTLE_S, else None."""
        if self.pending.strip() and self.mtime is not None and now - self.mtime >= SETTLE_S:
            return self.pending.decode("utf-8", "replace").rstrip("\r")
        return None

    def age(self, now: float) -> float | None:
        return None if self.mtime is None else round(max(0.0, now - self.mtime), 1)


class CsvLog:
    """train-log.csv / val-log.csv: numeric series for the chart + raw strings of the last row."""

    def __init__(self, path: Path, rel: str, default_cols: tuple[str, ...], series: tuple[str, ...]):
        self.reader = TailReader(path)
        self.rel = rel
        self.default_cols = default_cols
        self.series_cols = series
        self._clear()

    def _clear(self) -> None:
        self.cols: list[str] | None = None
        self.series: dict[str, list[float | None]] = {c: [] for c in self.series_cols}
        self.last: dict[str, str] | None = None
        self.bad_rows = 0

    def _row(self, line: str, commit: bool) -> dict[str, str] | None:
        """Parse one CSV line. Returns the row dict, or None for a header / malformed line."""
        try:
            fields = [f.strip() for f in next(csv.reader([line]))]
        except (csv.Error, StopIteration):
            fields = []
        cols = self.cols
        if cols is None:
            low = [f.lower() for f in fields]
            if "step" in low:                       # header line
                if commit:
                    self.cols = low
                return None
            cols = list(self.default_cols)
            if commit:
                self.cols = cols
        if len(fields) != len(cols) or num(fields[cols.index("step")]) is None:
            if commit:
                self.bad_rows += 1
            return None
        return dict(zip(cols, fields))

    def update(self) -> None:
        restarted, lines = self.reader.poll()
        if restarted:
            self._clear()
        for line in lines:
            row = self._row(line, commit=True)
            if row is not None:
                for c in self.series_cols:
                    self.series[c].append(num(row.get(c)))
                self.last = row

    def snapshot(self, now: float, all_points: bool) -> dict:
        series = {c: list(v) for c, v in self.series.items()}
        last = self.last
        tail = self.reader.settled_tail(now)
        if tail is not None:
            row = self._row(tail, commit=False)
            if row is not None:
                for c in self.series_cols:
                    series[c].append(num(row.get(c)))
                last = row
        n = len(series[self.series_cols[0]])
        idx = range(n) if all_points else downsample_idx(n)
        return {
            "path": self.rel,
            "exists": self.reader.exists,
            "rows": n,
            "bad_rows": self.bad_rows,
            "age_s": self.reader.age(now),
            "points": {c: [v[i] for i in idx] for c, v in series.items()},
            "last": last,
        }


class JsonlCounts:
    """*_predictions.jsonl: lines written, errors and records per x_upstream."""

    def __init__(self, key: str, label: str, path: Path, rel: str, total: int):
        self.key, self.label, self.rel, self.total = key, label, rel, total
        self.reader = TailReader(path)
        self._clear()

    def _clear(self) -> None:
        self.done = 0
        self.errors = 0
        self.bad_lines = 0
        self.upstreams: Counter[str] = Counter()

    @staticmethod
    def classify(line: str) -> tuple[bool, bool, str | None]:
        """(parse_ok, is_error, x_upstream). Error = status != 200, answer null, or error set."""
        try:
            rec = json.loads(line)
        except ValueError:
            return False, True, None
        if not isinstance(rec, dict):
            return False, True, None
        try:
            ok_status = int(rec.get("status")) == 200
        except (TypeError, ValueError):
            ok_status = False
        err = rec.get("error")
        is_error = (not ok_status) or rec.get("answer") is None or err not in (None, "")
        up = rec.get("x_upstream")
        return True, is_error, (str(up) if up not in (None, "") else "(none)")

    def _add(self, line: str) -> None:
        parsed, is_error, up = self.classify(line)
        self.done += 1
        self.errors += is_error
        self.bad_lines += not parsed
        if up is not None:
            self.upstreams[up] += 1

    def update(self) -> None:
        restarted, lines = self.reader.poll()
        if restarted:
            self._clear()
        for line in lines:
            self._add(line)

    def snapshot(self, now: float) -> dict:
        done, errors, ups = self.done, self.errors, Counter(self.upstreams)
        tail = self.reader.settled_tail(now)
        if tail is not None:
            parsed, is_error, up = self.classify(tail)
            if parsed:                       # an incomplete JSON fragment is never counted
                done += 1
                errors += is_error
                ups[up] += 1
        return {
            "key": self.key, "label": self.label, "path": self.rel,
            "exists": self.reader.exists, "total": self.total,
            "done": done, "errors": errors, "bad_lines": self.bad_lines,
            "upstreams": dict(sorted(ups.items())),
            "age_s": self.reader.age(now),
        }


# ---------------------------------------------------------------- nvidia-smi · git · vast.jpg
class GpuReader:
    def __init__(self, fake: bool):
        self.fake = fake
        self.lock = threading.Lock()
        self.at = 0.0
        self.cached: dict = {"gpus": [], "ts_utc": None, "error": "not polled yet"}

    def get(self) -> dict:
        with self.lock:
            now = time.time()
            if now - self.at >= GPU_CACHE_S:
                gpus, error = self._fake(now) if self.fake else self._query()
                self.cached = {"gpus": gpus, "ts_utc": iso(now), "error": error}
                self.at = now
            return self.cached

    @staticmethod
    def _gpu(fields: list[str]) -> dict:
        raw = dict(zip(GPU_FIELDS, fields))
        g: dict = {"index": raw["index"], "name": raw["name"]}
        for k in GPU_FIELDS[2:]:
            g[k] = num(raw[k])
        g["raw"] = {k: raw[k] for k in GPU_FIELDS[2:]}
        return g

    def _query(self) -> tuple[list[dict], str | None]:
        exe = "/usr/bin/nvidia-smi" if os.access("/usr/bin/nvidia-smi", os.X_OK) else shutil.which("nvidia-smi")
        if not exe:
            return [], "nvidia-smi not found"
        try:
            p = subprocess.run([exe, f"--query-gpu={GPU_QUERY}", "--format=csv,noheader,nounits"],
                               capture_output=True, text=True, timeout=4)
        except (OSError, subprocess.TimeoutExpired) as e:
            return [], f"nvidia-smi failed: {e}"
        if p.returncode != 0:
            msg = (p.stderr or p.stdout).strip().splitlines()
            return [], f"nvidia-smi exit {p.returncode}: {msg[0] if msg else ''}"
        gpus = []
        for line in p.stdout.splitlines():
            parts = [s.strip() for s in line.split(",")]
            if len(parts) < 7:
                continue
            # a GPU name containing a comma would split; the last 5 fields are always numeric
            gpus.append(self._gpu([parts[0], ", ".join(parts[1:-5])] + parts[-5:]))
        return gpus, (None if gpus else "nvidia-smi returned no GPUs")

    @staticmethod
    def _fake(now: float) -> tuple[list[dict], str | None]:
        gpus = []
        for i in range(2):
            util = 88 + 10 * math.sin(now / 7 + i)
            mem = 20100 + 900 * math.sin(now / 31 + i * 2)
            fields = [str(i), "NVIDIA GeForce RTX 4090 (dry-run)", f"{util:.0f}", f"{mem:.0f}", "24564",
                      f"{290 + 35 * math.sin(now / 5 + i):.2f}", f"{64 + 4 * math.sin(now / 40 + i):.0f}"]
            gpus.append(GpuReader._gpu(fields))
        return gpus, None


class CommitReader:
    def __init__(self, repo: Path):
        self.repo = repo
        self.lock = threading.Lock()
        self.at = -COMMIT_CACHE_S
        self.sha: str | None = None
        self.error: str | None = None

    def get(self) -> dict:
        with self.lock:
            now = time.monotonic()
            if now - self.at >= COMMIT_CACHE_S:
                self.at = now
                try:
                    p = subprocess.run(["git", "-C", str(self.repo), "rev-parse", "--short", "HEAD"],
                                       capture_output=True, text=True, timeout=5)
                    out = p.stdout.strip()
                    self.sha, self.error = (out, None) if p.returncode == 0 and out else \
                        (None, (p.stderr.strip().splitlines() or ["git rev-parse failed"])[-1])
                except (OSError, subprocess.TimeoutExpired) as e:
                    self.sha, self.error = None, f"git failed: {e}"
            return {"sha": self.sha, "error": self.error}


class VastImage:
    """Keeps the last complete JPEG so a half-uploaded vast.jpg is never served."""

    def __init__(self, path: Path):
        self.path = path
        self.lock = threading.Lock()
        self.key: tuple[int, int] | None = None
        self.good: tuple[bytes, float] | None = None     # (bytes, mtime)
        self.last_incomplete = False

    def refresh(self) -> None:
        with self.lock:
            try:
                st = self.path.stat()
            except OSError:
                self.key, self.good, self.last_incomplete = None, None, False
                return
            key = (st.st_mtime_ns, st.st_size)
            if key == self.key or st.st_size > MAX_VAST_BYTES:
                return
            self.key = key
            try:
                data = self.path.read_bytes()
            except OSError:
                return
            complete = data[:2] == b"\xff\xd8" and b"\xff\xd9" in data[-16:]
            self.last_incomplete = not complete
            if complete:
                self.good = (data, st.st_mtime)

    def body(self) -> bytes | None:
        with self.lock:
            return self.good[0] if self.good else None

    def meta(self, now: float) -> dict:
        with self.lock:
            if not self.good:
                return {"exists": False, "path": str(self.path), "uploading": self.last_incomplete}
            data, mtime = self.good
            return {"exists": True, "url": "vast.jpg", "mtime_utc": iso(mtime),
                    "age_s": round(max(0.0, now - mtime), 1), "bytes": len(data),
                    "uploading": self.last_incomplete}


def read_phase(path: Path) -> str | None:
    try:
        text = path.read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
        return None
    return text.splitlines()[0].strip()[:40] if text else None


# ---------------------------------------------------------------- state
class Feed:
    def __init__(self, *, results: Path, evidence: Path, phase_file: Path, vast_image: Path,
                 nonce: str, tag: str, quality_total: int, val_total: int, dry_run: bool):
        self.results, self.phase_file = results, phase_file
        self.nonce, self.tag, self.dry_run = nonce, tag, dry_run
        self.lock = threading.Lock()
        self.train = CsvLog(results / "train/train-log.csv", "train/train-log.csv", TRAIN_COLS, TRAIN_SERIES)
        self.val = CsvLog(results / "train/val-log.csv", "train/val-log.csv", VAL_COLS, VAL_SERIES)
        totals = {"quality": quality_total, "val": val_total}
        self.evals = [JsonlCounts(k, label, results / rel, rel, totals[which])
                      for k, label, rel, which in EVAL_FILES]
        self.gpu = GpuReader(fake=dry_run)
        self.commit = CommitReader(evidence)
        self.vast = VastImage(vast_image)

    def state(self) -> dict:
        with self.lock:
            now = time.time()
            for part in (self.train, self.val, *self.evals):
                part.update()
            train = self.train.snapshot(now, all_points=False)
            val = self.val.snapshot(now, all_points=True)
            evals = [e.snapshot(now) for e in self.evals]
        self.vast.refresh()
        gpu = self.gpu.get()
        return {
            "schema": 1,
            "ts_utc": iso(now),
            "dry_run": self.dry_run,
            "tag": self.tag or None,
            "nonce": self.nonce or None,
            "phase": read_phase(self.phase_file),
            "commit": self.commit.get(),
            "gpus": gpu["gpus"],
            "gpu": {"ts_utc": gpu["ts_utc"], "error": gpu["error"]},
            "train": train,
            "val": val,
            "eval": evals,
            "vast": self.vast.meta(now),
        }


# ---------------------------------------------------------------- synthetic data for --dry-run
class Synthetic:
    """A small fake training/eval run written into a temp dir; it keeps growing while served."""

    STEPS_PER_EPOCH = 250
    TOTAL_STEPS = 750
    STEP_SECONDS = 1.4

    def __init__(self, root: Path, tag: str):
        self.root = root
        self.results = root / "results"
        self.tag = tag or "hw-dryrun"
        self.rng = random.Random(16)
        self.step = 0
        self.trained_done = 0

    @property
    def train_csv(self) -> Path:
        return self.results / "train/train-log.csv"

    def _append(self, rel: str, text: str) -> None:
        with open(self.results / rel, "a", encoding="utf-8", newline="") as f:
            f.write(text)

    def _train_row(self, step: int, ts: float) -> str:
        loss = 1.95 * math.exp(-step / 140) + 0.42 + self.rng.gauss(0, 0.035)
        warm = 30
        lr = 2e-4 * (step / warm if step < warm else
                     0.5 * (1 + math.cos(math.pi * (step - warm) / (self.TOTAL_STEPS - warm))))
        mem = 18432 + self.rng.randint(-96, 96)
        return f"{self.tag},{iso(ts)},{step},{step / self.STEPS_PER_EPOCH:.4f},{loss:.6f},{lr:.6e},{mem}\n"

    def _val_row(self, step: int, ts: float) -> str:
        epoch = step // self.STEPS_PER_EPOCH
        val_loss = 0.62 + 0.9 * math.exp(-epoch / 1.2) + self.rng.gauss(0, 0.01)
        acc = 88.0 - 30.0 * math.exp(-epoch / 1.1) + self.rng.gauss(0, 0.4)
        return f"{self.tag},{iso(ts)},{epoch},{step},{val_loss:.6f},{acc:.2f}\n"

    def _prediction(self, i: int, model: str, error: bool, ts: float) -> str:
        rid = "%032x" % self.rng.getrandbits(128)
        rec = {"tag": self.tag, "id": f"{i:08x}", "model": model, "request_id": rid,
               "x_upstream": f"127.0.0.1:{8001 + i % 2}", "t_send": iso(ts - 0.9), "t_recv": iso(ts),
               "status": 500 if error else 200,
               "raw": {"text": "" if error else '{"category":"Apparel"}', "logprobs": [], "completion_tokens": 0 if error else 41},
               "answer": None if error else {"category": "Apparel", "gender": "Unisex", "colour": "Black",
                                             "description": "Dry-run product"},
               "error": "HTTP 500" if error else None}
        return json.dumps(rec, separators=(",", ":")) + "\n"

    def seed(self, steps: int = 420) -> None:
        (self.results / "train").mkdir(parents=True, exist_ok=True)
        (self.results / "quality").mkdir(parents=True, exist_ok=True)
        (self.root / "PHASE").write_text("train\n", encoding="utf-8")
        now = time.time()
        t0 = now - steps * self.STEP_SECONDS
        rows = [",".join(TRAIN_COLS) + "\n"]
        vals = [",".join(VAL_COLS) + "\n"]
        for s in range(1, steps + 1):
            ts = t0 + s * self.STEP_SECONDS
            rows.append(self._train_row(s, ts))
            if s % self.STEPS_PER_EPOCH == 0:
                vals.append(self._val_row(s, ts + 30))
        self.train_csv.write_text("".join(rows), encoding="utf-8")
        (self.results / "train/val-log.csv").write_text("".join(vals), encoding="utf-8")
        self.step = steps
        base = "".join(self._prediction(i, "baseline", i in (17, 123), now - 900 + i) for i in range(200))
        (self.results / "quality/baseline_predictions.jsonl").write_text(base, encoding="utf-8")
        self.trained_done = 137
        trained = "".join(self._prediction(i, "trained", False, now - 300 + i) for i in range(self.trained_done))
        # plus a half-written last line: must NOT be counted
        trained += self._prediction(self.trained_done, "trained", False, now)[:57]
        (self.results / "quality/predictions.jsonl").write_text(trained, encoding="utf-8")

    def advance(self) -> None:
        """Called every second while serving: one more optimizer step, sometimes more answers."""
        now = time.time()
        if self.step < self.TOTAL_STEPS:
            self.step += 1
            self._append("train/train-log.csv", self._train_row(self.step, now))
            if self.step % self.STEPS_PER_EPOCH == 0:
                self._append("train/val-log.csv", self._val_row(self.step, now))
        if self.trained_done < 200 and self.step % 3 == 0:
            path = self.results / "quality/predictions.jsonl"
            data = path.read_bytes()
            if data and not data.endswith(b"\n"):    # the seeded half-written line: drop it
                os.truncate(path, data.rfind(b"\n") + 1)
            self._append("quality/predictions.jsonl",
                         self._prediction(self.trained_done, "trained", self.trained_done == 160, now))
            self.trained_done += 1


# ---------------------------------------------------------------- HTTP
LOOPBACK_NAMES = {"127.0.0.1", "localhost", "[::1]"}


def host_name(header: str | None) -> str:
    """Host header without the port ('[::1]:8765' -> '[::1]', 'localhost:9000' -> 'localhost')."""
    h = (header or "127.0.0.1").strip().lower()
    if h.startswith("["):
        return h[: h.find("]") + 1]
    return h.rsplit(":", 1)[0]


def make_handler(feed: Feed, index_path: Path, verbose: bool):
    class Handler(BaseHTTPRequestHandler):
        server_version = "hw-dashboard-feed/1"

        def do_GET(self) -> None:  # noqa: N802 (http.server naming)
            self._route(head=False)

        def do_HEAD(self) -> None:  # noqa: N802
            self._route(head=True)

        def _route(self, head: bool) -> None:
            # Host check blocks DNS-rebinding pages from reading the feed via the tunnel.
            if host_name(self.headers.get("Host")) not in LOOPBACK_NAMES:
                return self._send(403, "text/plain; charset=utf-8", b"forbidden host\n", head)
            path = urlsplit(self.path).path
            if path in ("/", "/index.html"):
                try:
                    body = index_path.read_bytes()
                except OSError:
                    return self._send(500, "text/plain; charset=utf-8", b"index.html missing\n", head)
                return self._send(200, "text/html; charset=utf-8", body, head)
            if path == "/api/state":
                body = json.dumps(feed.state(), separators=(",", ":"), allow_nan=False).encode()
                return self._send(200, "application/json", body, head)
            if path == "/vast.jpg":
                feed.vast.refresh()
                body = feed.vast.body()
                if body is None:
                    return self._send(404, "text/plain; charset=utf-8", b"no vast.jpg yet\n", head)
                return self._send(200, "image/jpeg", body, head)
            return self._send(404, "text/plain; charset=utf-8", b"not found\n", head)

        def _send(self, code: int, ctype: str, body: bytes, head: bool) -> None:
            try:
                self.send_response(code)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.end_headers()
                if not head:
                    self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def log_message(self, fmt: str, *args) -> None:
            if verbose:
                sys.stderr.write(f"[feed] {self.address_string()} {fmt % args}\n")

    return Handler


def is_loopback(host: str) -> bool:
    try:
        infos = socket.getaddrinfo(host, None)
    except socket.gaierror:
        return False
    return bool(infos) and all(ipaddress.ip_address(i[4][0].split("%")[0]).is_loopback for i in infos)


def parse_args(argv=None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(
        description="Live Training Dashboard feed: serves index.html, vast.jpg and /api/state on 127.0.0.1.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="Examples:" + __doc__.split("Examples:")[1])
    ap.add_argument("--results", type=expand, default=expand(os.environ.get("HW_RESULTS", "~/hw/results")),
                    help="results dir (default: $HW_RESULTS or ~/hw/results)")
    ap.add_argument("--evidence", type=expand, default=expand("~/evidence"),
                    help="evidence git repo for the short commit sha (default: ~/evidence)")
    ap.add_argument("--phase-file", type=expand, default=expand("~/hw/PHASE"), help="default: ~/hw/PHASE")
    ap.add_argument("--vast-image", type=expand, default=expand("~/hw/dashboard/vast.jpg"),
                    help="where capture.mjs uploads the blurred Vast.ai screenshot "
                         "(default: ~/hw/dashboard/vast.jpg; keep it outside ~/hw/results and ~/evidence)")
    ap.add_argument("--host", default="127.0.0.1", help="bind address; loopback only (default: 127.0.0.1)")
    ap.add_argument("--port", type=int, default=8765, help="default: 8765")
    ap.add_argument("--quality-total", type=int, default=200,
                    help="items in the hidden test set (baseline/predictions.jsonl), default 200")
    ap.add_argument("--val-total", type=int, default=1000, help="validation items (val_predictions.jsonl), default 1000")
    ap.add_argument("--nonce", default=os.environ.get("NONCE", ""), help="default: $NONCE")
    ap.add_argument("--tag", default=os.environ.get("HW_TAG") or os.environ.get("STUDENT_TAG", ""),
                    help="machine tag (default: $HW_TAG or $STUDENT_TAG)")
    ap.add_argument("--dry-run", action="store_true",
                    help="no GPU needed: fake nvidia-smi + synthetic, growing logs in a temp dir")
    ap.add_argument("--once", action="store_true", help="print one /api/state JSON to stdout and exit")
    ap.add_argument("--verbose", action="store_true", help="log every HTTP request to stderr")
    return ap.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    if not is_loopback(args.host):
        print(f"[feed] refusing to bind {args.host!r}: loopback only (use an SSH tunnel)", file=sys.stderr)
        return 2

    tmp = None
    sim = None
    if args.dry_run:
        tmp = tempfile.TemporaryDirectory(prefix="hw-dashboard-dry-")
        root = Path(tmp.name)
        sim = Synthetic(root, args.tag)
        sim.seed()
        results, evidence, phase_file, vast_image = sim.results, root / "evidence", root / "PHASE", root / "vast.jpg"
        nonce = args.nonce or "dryrun000000"
        tag = sim.tag
    else:
        results, evidence, phase_file, vast_image = args.results, args.evidence, args.phase_file, args.vast_image
        nonce, tag = args.nonce, args.tag
        if not nonce:
            print("[feed] warning: NONCE is not set (export NONCE=...)", file=sys.stderr)

    feed = Feed(results=results, evidence=evidence, phase_file=phase_file, vast_image=vast_image,
                nonce=nonce, tag=tag, quality_total=args.quality_total, val_total=args.val_total,
                dry_run=args.dry_run)
    try:
        if args.once:
            print(json.dumps(feed.state(), indent=2, allow_nan=False))
            return 0

        index_path = HERE / "index.html"
        try:
            server = ThreadingHTTPServer((args.host, args.port), make_handler(feed, index_path, args.verbose))
        except OSError as e:
            print(f"[feed] cannot listen on {args.host}:{args.port}: {e}", file=sys.stderr)
            return 1
        server.daemon_threads = True

        def _stop(signum, frame):
            raise KeyboardInterrupt
        signal.signal(signal.SIGTERM, _stop)

        if sim is not None:
            def _grow():
                while True:
                    time.sleep(1.0)
                    sim.advance()
            threading.Thread(target=_grow, daemon=True).start()

        print(f"[feed] http://{args.host}:{args.port}/  results={results}  phase={phase_file}  "
              f"evidence={evidence}  vast={vast_image}{'  (DRY-RUN)' if args.dry_run else ''}", file=sys.stderr)
        print(f"[feed] from your machine: ssh -N -L {args.port}:127.0.0.1:{args.port} -p <port> root@<host>",
              file=sys.stderr)
        try:
            server.serve_forever(poll_interval=0.5)
        except KeyboardInterrupt:
            pass
        finally:
            server.server_close()
        print("[feed] stopped", file=sys.stderr)
        return 0
    finally:
        if tmp is not None:
            tmp.cleanup()


if __name__ == "__main__":
    sys.exit(main())
