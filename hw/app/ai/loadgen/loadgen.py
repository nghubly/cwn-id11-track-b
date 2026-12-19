#!/usr/bin/env python3
"""loadgen.py — Serving benchmark, track B (central "การวัด Serving" · NFR-01 · NFR-03 · DESIGN 5.1).

Capacity mode (one config at a time; switch with ai/serve/cluster.sh c1|c2|c3, which also restarts NGINX):
  * closed-loop users, think time 0, N = 1, 2, 4, …, 512, each level = warm-up 10 s + measure 60 s
  * user u sends its j-th request with ORDER[(u + j) % len(ORDER)] (ORDER of the hidden set by NONCE)
  * stream: true · stream_options.include_usage · temperature 0 · max_tokens 160 · same prompt / image_size
    as run_eval.py (body built by run_eval.build_body)
  * timeout 60 s up to the last chunk · error = HTTP != 200 · timeout · stream broken before [DONE] ·
    completion_tokens < 2
  * stop after 2 consecutive failing levels (or after 512)
  * every request (warm-up and errors included) is appended to <results>/serving/loadgen_raw.jsonl

Failover mode (--failover, config "failover"): N_f = max(1, floor(capacity_c3 * 0.5)) users for 90 s, no
warm-up; at second 30 runs --stop-cmd (default: cluster.sh kill-gpu 1), never restarts before 90 s
(--restart-cmd optional, run after 90 s); writes failover_timeline.json.

Per request: ttft_ms = t_first - t_start (first chunk that carries answer text) ·
speed_tps = (completion_tokens - 1) / max(t_end - t_first, 0.001) — computed from the millisecond
timestamps that are written, so summarize.py / hw_checker get the same numbers.

HTTP is a small stdlib asyncio client (HTTP/1.1, chunked, one connection per request) so 512 streams
need no extra packages. Nothing runs at import time.

Env: NONCE · HW_TAG | STUDENT_TAG · AI_API_KEY · HW_RESULTS · HW_HIDDEN · IMAGE_SIZE

Examples:
  python3 loadgen.py --config c1                     # full protocol, appends to loadgen_raw.jsonl
  python3 loadgen.py --config c2 --levels 1,2 --warmup 2 --measure 5 --out /tmp/raw.jsonl   # rehearsal
  python3 loadgen.py --failover                       # N_f from summary.json / loadgen_raw.jsonl (c3)
  python3 loadgen.py --failover --n-users 4 --stop-cmd "docker compose stop mock-ai-1" --stopped-upstream mock-ai-1:9000
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import shlex
import sys
import time
from pathlib import Path
from urllib.parse import urlsplit

_HERE = Path(__file__).resolve().parent
_AI = _HERE.parent
for _p in (str(_HERE), str(_AI / "eval"), str(_AI / "train")):
    if _p not in sys.path:
        sys.path.insert(0, _p)
import summarize as S  # noqa: E402

TIMEOUT_S = 60.0
DEFAULT_BASE_URL = "http://127.0.0.1:8080"
# kill-gpu = SIGKILL of the whole GPU 1 process group at once (README: stop at second 30 ±2 s)
DEFAULT_STOP_CMD = f"bash {shlex.quote(str(_AI / 'serve' / 'cluster.sh'))} kill-gpu 1"


# ---------------------------------------------------------------- pure helpers
def iso_ms(t: float | None) -> str | None:
    if t is None:
        return None
    ms = int(round(t * 1000))
    sec, rem = divmod(ms, 1000)
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(sec)) + f".{rem:03d}Z"


def round_ms(t: float | None) -> float | None:
    return None if t is None else round(t * 1000) / 1000.0


def item_for(order: list, user: int, j: int):
    """Central README: user u, request j -> ORDER[(u + j) % len(ORDER)]."""
    return order[(user + j) % len(order)]


def parse_levels(text: str) -> list[int]:
    return [int(x) for x in text.split(",") if x.strip()]


class ChunkedDecoder:
    """Incremental HTTP/1.1 chunked transfer decoder. feed() returns decoded bytes; .done after the 0 chunk."""

    def __init__(self):
        self.buf = b""
        self.left = None      # bytes left in the current chunk (None = expecting a size line)
        self.done = False

    def feed(self, data: bytes) -> bytes:
        self.buf += data
        out = bytearray()
        while not self.done:
            if self.left is None:
                i = self.buf.find(b"\r\n")
                if i < 0:
                    break
                size_txt = self.buf[:i].split(b";", 1)[0].strip()
                self.buf = self.buf[i + 2:]
                size = int(size_txt or b"0", 16)
                if size == 0:
                    self.done = True
                    break
                self.left = size
            if self.left > 0:
                take = self.buf[: self.left]
                out += take
                self.buf = self.buf[len(take):]
                self.left -= len(take)
                if self.left > 0:
                    break
            if len(self.buf) < 2:
                break
            self.buf = self.buf[2:]   # CRLF after the chunk data
            self.left = None
        return bytes(out)


class SSEParser:
    """Feed decoded body bytes; returns the list of `data:` payloads of completed events."""

    def __init__(self):
        self.buf = b""
        self.data: list[str] = []

    def feed(self, data: bytes) -> list[str]:
        self.buf += data
        events = []
        while True:
            i = self.buf.find(b"\n")
            if i < 0:
                break
            line = self.buf[:i].rstrip(b"\r").decode("utf-8", "replace")
            self.buf = self.buf[i + 1:]
            if line == "":
                if self.data:
                    events.append("\n".join(self.data))
                    self.data = []
            elif line.startswith("data:"):
                v = line[5:]
                self.data.append(v[1:] if v.startswith(" ") else v)
        return events


def chunk_has_text(obj: dict) -> bool:
    for ch in obj.get("choices") or []:
        delta = ch.get("delta") or {}
        if delta.get("content"):
            return True
    return False


def finalize(rec: dict) -> dict:
    """Round times to ms (what is written), derive ttft_ms / speed_tps exactly like summarize.py."""
    for k in ("t_start", "t_first", "t_end"):
        rec[k] = round_ms(rec.get(k))
    out = {k: v for k, v in rec.items() if k not in ("t_start", "t_first", "t_end")}
    out["t_start"], out["t_first"], out["t_end"] = iso_ms(rec["t_start"]), iso_ms(rec["t_first"]), iso_ms(rec["t_end"])
    ok = not S.is_error(out)
    out["ttft_ms"] = round(S.ttft_ms(out), 3) if ok else None
    out["speed_tps"] = round(S.speed_tps(out), 4) if ok else None
    return out


# ---------------------------------------------------------------- network
async def stream_request(host: str, port: int, path: str, body: bytes, headers: dict,
                         timeout: float = TIMEOUT_S) -> dict:
    """POST one streaming request. Returns status, request_id, x_upstream, t_start/t_first/t_end (epoch),
    completion_tokens, stream_broken, error."""
    rec = {"status": 0, "request_id": None, "x_upstream": None, "t_start": time.time(), "t_first": None,
           "t_end": None, "completion_tokens": None, "stream_broken": False, "error": None}
    state = {"headers_seen": False, "done": False}
    writer = None

    async def run():
        nonlocal writer
        reader, writer = await asyncio.open_connection(host, port)
        head = [f"POST {path} HTTP/1.1", f"Host: {host}:{port}", f"Content-Length: {len(body)}",
                "Accept: text/event-stream", "Connection: close"]
        head += [f"{k}: {v}" for k, v in headers.items()]
        writer.write(("\r\n".join(head) + "\r\n\r\n").encode("latin-1") + body)
        await writer.drain()
        raw_head = await reader.readuntil(b"\r\n\r\n")
        lines = raw_head.decode("latin-1").split("\r\n")
        rec["status"] = int(lines[0].split()[1])
        hdr = {}
        for ln in lines[1:]:
            if ":" in ln:
                k, v = ln.split(":", 1)
                hdr[k.strip().lower()] = v.strip()
        rec["request_id"] = hdr.get("x-request-id")
        rec["x_upstream"] = hdr.get("x-upstream")
        state["headers_seen"] = True
        chunked = "chunked" in hdr.get("transfer-encoding", "").lower()
        length = int(hdr["content-length"]) if "content-length" in hdr and not chunked else None
        if rec["status"] != 200:
            rec["error"] = f"HTTP {rec['status']}"
            return
        dec = ChunkedDecoder() if chunked else None
        sse = SSEParser()
        got = 0
        while not state["done"]:
            data = await reader.read(65536)
            if not data:
                break
            if dec is not None:
                payload = dec.feed(data)
            else:
                payload = data
                got += len(data)
            now = time.time()
            for ev in sse.feed(payload):
                if ev.strip() == "[DONE]":
                    state["done"] = True
                    rec["t_end"] = now
                    break
                try:
                    obj = json.loads(ev)
                except ValueError:
                    continue
                if rec["t_first"] is None and chunk_has_text(obj):
                    rec["t_first"] = now
                usage = obj.get("usage")
                if isinstance(usage, dict) and usage.get("completion_tokens") is not None:
                    rec["completion_tokens"] = usage["completion_tokens"]
            if (dec is not None and dec.done) or (length is not None and got >= length):
                break
        if not state["done"]:
            rec["stream_broken"] = True
            rec["error"] = "stream ended before [DONE]"
            rec["t_end"] = time.time()

    try:
        await asyncio.wait_for(run(), timeout=timeout)
    except asyncio.TimeoutError:
        rec.update(status=0, error=f"timeout > {timeout:g} s", t_end=None)
    except (ConnectionError, OSError, asyncio.IncompleteReadError, ValueError, IndexError) as e:
        if state["headers_seen"] and rec["status"] == 200:
            rec.update(stream_broken=True, error=f"stream broken: {type(e).__name__}: {e}", t_end=time.time())
        else:
            rec.update(status=0, error=f"connect: {type(e).__name__}: {e}", t_end=time.time())
    finally:
        if writer is not None:
            writer.close()
    if rec["error"] is None:
        ct = rec["completion_tokens"]
        if not isinstance(ct, int) or ct < 2:
            rec["error"] = f"completion_tokens < 2 ({ct})"
        elif rec["t_first"] is None:
            rec["error"] = "no chunk with answer text"
    return rec


class Runner:
    def __init__(self, a, order: list[str], bodies: dict[str, bytes], names: dict[str, str], tag: str, out: Path):
        u = urlsplit(a.base_url)
        self.host, self.port = u.hostname or "127.0.0.1", u.port or 80
        self.path = (u.path.rstrip("/") or "") + "/v1/chat/completions"
        self.order, self.bodies, self.names = order, bodies, names
        self.tag, self.out, self.api_key = tag, out, a.api_key
        self.item_name = not a.no_item_name
        self.timeout = a.timeout
        self.fh = None

    def headers(self, item_id: str) -> dict:
        from urllib.parse import quote
        h = {"Content-Type": "application/json"}
        if self.api_key:
            h["Authorization"] = f"Bearer {self.api_key}"
        if self.item_name:
            h["X-Item-Name"] = quote(self.names[item_id], safe="")
            h["X-Attempt"] = "1"
        return h

    def write(self, rec: dict) -> None:
        if self.fh is None:
            self.out.parent.mkdir(parents=True, exist_ok=True)
            self.fh = open(self.out, "a", encoding="utf-8")
        self.fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
        self.fh.flush()

    async def user(self, config: str, n: int, run: int, u: int, level_start: float, stop_at: float, sink: list):
        j = 0
        while time.time() < stop_at:
            item_id = item_for(self.order, u, j)
            r = await stream_request(self.host, self.port, self.path, self.bodies[item_id], self.headers(item_id),
                                     self.timeout)
            rec = {"tag": self.tag, "config": config, "n": n, "run": run, "user": u, "item_id": item_id,
                   "level_start": iso_ms(round_ms(level_start)), **r}
            rec = finalize(rec)
            self.write(rec)
            sink.append(rec)
            j += 1

    async def level(self, config: str, n: int, run: int, duration: float, level_start: float | None = None) -> list:
        level_start = level_start if level_start is not None else time.time()
        sink: list = []
        await asyncio.gather(*(self.user(config, n, run, u, level_start, level_start + duration, sink) for u in range(n)))
        return sink


# ---------------------------------------------------------------- setup
def raise_nofile(min_files: int = 4096) -> None:
    try:
        import resource
        soft, hard = resource.getrlimit(resource.RLIMIT_NOFILE)
        if soft < min_files:
            resource.setrlimit(resource.RLIMIT_NOFILE, (min(min_files, hard), hard))
    except (ImportError, ValueError, OSError):
        pass


def prepare_bodies(a, results: Path):
    import run_eval as E
    import prompt as P
    nonce = E.resolve_nonce(a.nonce)
    size = E.resolve_image_size(a.image_size, results)
    system_prompt = P.load_system_prompt(a.prompt or E.default_prompt_file(results))
    hidden_dir = E.C.expand(a.hidden_dir or os.environ.get("HW_HIDDEN", "~/hw/hidden_eval"))
    items = E.hidden_items(hidden_dir)
    by_id = {it["id"]: it for it in items}
    order = E.order_ids(list(by_id), nonce)
    model = E.MODEL_NAMES[a.model]
    bodies = {i: json.dumps(E.build_body(system_prompt, E.image_data_url(by_id[i]["path"], size), model,
                                         stream=True)).encode() for i in order}
    names = {i: by_id[i]["name"] for i in order}
    print(f"[loadgen] {len(order)} items · image_size={size} · model={model}", flush=True)
    return order, bodies, names


def resolve_failover_users(a, raw_path: Path, serving: Path) -> int:
    if a.n_users:
        return a.n_users
    summ = serving / "summary.json"
    if summ.is_file():
        cap = json.loads(summ.read_text(encoding="utf-8")).get("c3", {}).get("capacity")
        if isinstance(cap, int):
            return S.failover_users(cap)
    if raw_path.exists():
        s = S.summarize(S.read_raw(raw_path))
        return S.failover_users(s["c3"]["capacity"])
    raise SystemExit("no summary.json / loadgen_raw.jsonl with c3 levels: pass --n-users")


async def run_cmd(cmd: str) -> int:
    proc = await asyncio.create_subprocess_shell(cmd)
    return await proc.wait()


async def capacity_mode(a, runner: Runner, existing: list[dict]) -> int:
    passes = []
    for n in a.levels:
        run = S.next_run(existing, a.config, n)
        ls = round_ms(time.time())   # the value written as level_start (ms) is the one used for counting
        print(f"[loadgen] {a.config} n={n} run={run} start {iso_ms(ls)} (warm-up {a.warmup:g} s + measure {a.measure:g} s)",
              flush=True)
        recs = await runner.level(a.config, n, run, a.warmup + a.measure, ls)
        existing.extend(recs)
        st = S.level_stats(recs, ls, a.warmup, a.measure)
        passes.append(st["pass"])
        print(f"[loadgen] {a.config} n={n}: requests={st['requests']} err%={st['error_rate_pct']} "
              f"ttft_p95={st['ttft_p95_ms']} ms speed_p5={st['speed_p5_tps']} tok/s pass={st['pass']}", flush=True)
        if S.should_stop(passes):
            print("[loadgen] 2 consecutive levels failed -> stop", flush=True)
            break
        if a.pause:
            await asyncio.sleep(a.pause)
    return 0


def timeline_out(path: Path, t0: float) -> Path:
    """README: hw_checker uses the FIRST run → the first failover owns failover_timeline.json; a re-run
    (e.g. to record the GIF again) goes to failover_timeline.rerun-<t0>.json and never overwrites it."""
    if not path.exists():
        return path
    return path.with_name(f"{path.stem}.rerun-{time.strftime('%Y%m%dT%H%M%SZ', time.gmtime(t0))}{path.suffix}")


async def failover_mode(a, runner: Runner, existing: list[dict], n_users: int, timeline_path: Path) -> int:
    run = S.next_run(existing, "failover", n_users)
    t0 = round_ms(time.time())
    timeline = {"tag": runner.tag, "t0_utc": iso_ms(round_ms(t0)), "stop_utc": None, "restart_utc": None,
                "stopped_upstreams": a.stopped_upstream, "n_users": n_users, "stop_cmd": a.stop_cmd,
                "restart_cmd": a.restart_cmd or None}
    print(f"[loadgen] failover n_users={n_users} t0={timeline['t0_utc']} stop at +{a.stop_at:g} s", flush=True)

    async def stopper():
        await asyncio.sleep(max(0.0, t0 + a.stop_at - time.time()))
        ts = time.time()
        timeline["stop_utc"] = iso_ms(round_ms(ts))
        print(f"[loadgen] stop upstream at {timeline['stop_utc']}: {a.stop_cmd}", flush=True)
        rc = await run_cmd(a.stop_cmd)
        timeline["stop_cmd_rc"] = rc
        timeline["stop_cmd_done_utc"] = iso_ms(time.time())

    stop_task = asyncio.create_task(stopper())
    recs = await runner.level("failover", n_users, run, a.duration, t0)
    await stop_task
    if a.restart_cmd:
        await asyncio.sleep(max(0.0, t0 + a.duration - time.time()))
        timeline["restart_utc"] = iso_ms(round_ms(time.time()))
        timeline["restart_cmd_rc"] = await run_cmd(a.restart_cmd)
    timeline["run"] = run
    timeline_path.parent.mkdir(parents=True, exist_ok=True)
    out = timeline_out(timeline_path, t0)
    out.write_text(json.dumps(timeline, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    st = S.failover_stats(recs, t0, S.parse_iso(timeline["stop_utc"]), n_users)
    print(f"[loadgen] failover errors 0-30/30-40/40-90 = {st['errors_0_30']}/{st['errors_30_40']}/{st['errors_40_90']} "
          f"stream_broken = {st['stream_broken_0_30']}/{st['stream_broken_30_40']}/{st['stream_broken_40_90']} "
          f"pass={st['pass']} · wrote {out}", flush=True)
    return 0


def parse_args(argv=None):
    ap = argparse.ArgumentParser(description="ShopSnap serving benchmark (track B, streaming)")
    m = ap.add_mutually_exclusive_group(required=True)
    m.add_argument("--config", choices=["c1", "c2", "c3"], help="capacity run of this config")
    m.add_argument("--failover", action="store_true", help="failover test on c3 (90 s)")
    ap.add_argument("--base-url", default=DEFAULT_BASE_URL)
    ap.add_argument("--model", choices=["baseline", "trained"], default="trained")
    ap.add_argument("--levels", type=parse_levels, default=list(S.LEVELS), help="default 1,2,4,…,512")
    ap.add_argument("--warmup", type=float, default=S.WARMUP_S)
    ap.add_argument("--measure", type=float, default=S.MEASURE_S)
    ap.add_argument("--pause", type=float, default=0.0, help="seconds between levels")
    ap.add_argument("--timeout", type=float, default=TIMEOUT_S)
    ap.add_argument("--n-users", type=int, default=0, help="failover users (default N_f from c3 capacity)")
    ap.add_argument("--duration", type=float, default=S.FAILOVER_S)
    ap.add_argument("--stop-at", type=float, default=S.FAILOVER_STOP_S)
    ap.add_argument("--stop-cmd", default=DEFAULT_STOP_CMD)
    ap.add_argument("--restart-cmd", default="", help="run after --duration (optional)")
    ap.add_argument("--stopped-upstream", action="append", default=None, help="repeatable (default 127.0.0.1:8002)")
    ap.add_argument("--results", type=Path, default=None)
    ap.add_argument("--hidden-dir", type=Path, default=None)
    ap.add_argument("--prompt", type=Path, default=None)
    ap.add_argument("--image-size", type=int, default=None)
    ap.add_argument("--out", type=Path, default=None, help="default <results>/serving/loadgen_raw.jsonl (appended)")
    ap.add_argument("--timeline", type=Path, default=None, help="default <results>/serving/failover_timeline.json")
    ap.add_argument("--nonce", default=None)
    ap.add_argument("--tag", default=None)
    ap.add_argument("--api-key", default=None)
    ap.add_argument("--no-item-name", action="store_true")
    a = ap.parse_args(argv)
    if a.stopped_upstream is None:
        a.stopped_upstream = ["127.0.0.1:8002"]
    if a.api_key is None:
        a.api_key = os.environ.get("AI_API_KEY", "")
    return a


def main(argv=None) -> int:
    a = parse_args(argv)
    import run_eval as E
    results = E.C.expand(a.results) if a.results else E.C.default_results()
    serving = results / "serving"
    out = a.out or serving / "loadgen_raw.jsonl"
    tag = E.resolve_tag(a.tag)
    raise_nofile(max(4096, max(a.levels) * 4))
    order, bodies, names = prepare_bodies(a, results)
    existing = S.read_raw(out) if out.exists() else []
    runner = Runner(a, order, bodies, names, tag, out)
    try:
        if a.failover:
            n_users = resolve_failover_users(a, out, serving)
            return asyncio.run(failover_mode(a, runner, existing, n_users, a.timeline or serving / "failover_timeline.json"))
        return asyncio.run(capacity_mode(a, runner, existing))
    finally:
        if runner.fh is not None:
            runner.fh.close()
        print(f"[loadgen] raw -> {out} · next: python3 {Path(__file__).with_name('summarize.py')}", flush=True)


if __name__ == "__main__":
    sys.exit(main())
