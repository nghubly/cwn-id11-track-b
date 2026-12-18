#!/usr/bin/env python3
"""run_eval.py — quality measurement through NGINX (FR-15 · NFR-02 · DESIGN 5.1/5.2 · central "การวัดคุณภาพ").

  --set hidden --model baseline  -> <results>/quality/baseline_predictions.jsonl
  --set hidden --model trained   -> <results>/quality/predictions.jsonl
  --set val    --model baseline|trained -> <results>/train/val_predictions.jsonl
                                   (one file holds both models; rows of the other model are kept)

Rules followed here:
  * every item goes to --base-url (NGINX, default http://127.0.0.1:8080) — never to an upstream directly
  * items are sent in ORDER = sorted(ids, key=sha256(f"{NONCE}:{id}")), 1 request per item, 4 in flight,
    no retries; failures (HTTP != 200 · > 60 s · unparsable content) are written with `error` and answer null
  * body exactly as DESIGN 5.1 (same prompt / image_size / temperature 0 / max_tokens 160 for both models);
    the image is resized long side -> image_size with ai/train/common.py (== web/lib/image.ts), JPEG q95
  * request_id / x_upstream are copied from the X-Request-Id / X-Upstream response headers, never invented
  * answer = to_answer(raw) from answer.py (port of web/lib/answer.ts)

Nothing touches the network at import time; only main() sends requests (stdlib urllib, no extra deps).

Env: NONCE (ORDER) · HW_TAG | STUDENT_TAG (tag) · AI_API_KEY (Bearer) · HW_RESULTS (~/hw/results) ·
     HW_DATA (~/hw/data/fashion, val images) · HW_HIDDEN (~/hw/hidden_eval: manifest.csv + images) · IMAGE_SIZE

Examples:
  python3 run_eval.py --set val --model baseline --limit 8 --dry-run      # build requests only, print a summary
  python3 run_eval.py --set hidden --model baseline
  python3 run_eval.py --set hidden --model trained
"""
from __future__ import annotations

import argparse
import base64
import csv
import hashlib
import json
import os
import shutil
import socket
import sys
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import quote

_HERE = Path(__file__).resolve().parent
_TRAIN = _HERE.parent / "train"
for _p in (str(_HERE), str(_TRAIN)):
    if _p not in sys.path:
        sys.path.insert(0, _p)
import common as C  # noqa: E402
import prompt as P  # noqa: E402
from answer import raw_from_completion, to_answer  # noqa: E402

DEFAULT_BASE_URL = "http://127.0.0.1:8080"
CONCURRENCY = 4
TIMEOUT_S = 60.0                       # > 60 s is a failure; exactly 60.000 s is still accepted
MODEL_NAMES = {"baseline": C.BASE_MODEL, "trained": "trained"}
OUT_NAMES = {("hidden", "baseline"): "baseline_predictions.jsonl",
             ("hidden", "trained"): "predictions.jsonl"}
VAL_OUT_NAME = "val_predictions.jsonl"
IMAGE_EXTS = (".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif")


# ---------------------------------------------------------------- pure helpers
def order_ids(ids, nonce: str) -> list[str]:
    """Central README: ORDER = sorted(IDS, key=lambda i: sha256(f"{NONCE}:{i}").hexdigest())."""
    return sorted(ids, key=lambda i: hashlib.sha256(f"{nonce}:{i}".encode()).hexdigest())


def iso_ms(t: float | None) -> str | None:
    """epoch seconds -> 2026-12-20T08:15:30.123Z (UTC, milliseconds)."""
    if t is None:
        return None
    ms = int(round(t * 1000))
    sec, rem = divmod(ms, 1000)
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(sec)) + f".{rem:03d}Z"


def image_data_url(path_or_img, size: int) -> str:
    """Resize long side -> size (common.prepare_image without the decode round-trip), JPEG q95, data URL.
    Same steps as web/lib/image.ts resizeForModel."""
    img = C.prepare_image(path_or_img, size, jpeg_quality=None)
    return "data:image/jpeg;base64," + base64.b64encode(C.encode_jpeg(img, C.JPEG_QUALITY)).decode("ascii")


def build_body(system_prompt: str, image_url: str, model: str, stream: bool = False) -> dict:
    """DESIGN 5.1 request body. `model` is the served name (trained / Qwen/Qwen3-VL-2B-Instruct)."""
    body = {
        "model": model,
        "messages": P.build_messages(system_prompt, image_url, C.USER_TEXT),
        "temperature": 0,
        "max_tokens": C.MAX_TOKENS,
        "logprobs": True,
        "top_logprobs": 1,
        "stream": bool(stream),
    }
    if stream:
        body["stream_options"] = {"include_usage": True}
    return body


def request_headers(api_key: str | None, item_name: str | None = None, attempt: int = 1) -> dict:
    h = {"Content-Type": "application/json"}
    if api_key:
        h["Authorization"] = f"Bearer {api_key}"
    if item_name is not None:
        h["X-Item-Name"] = quote(item_name, safe="")   # mock reads it · vLLM ignores it
        h["X-Attempt"] = str(attempt)
    return h


def answer_error(raw: dict | None) -> str | None:
    if raw is None:
        return "response has no choices[0].message.content"
    if to_answer(raw) is not None:
        return None
    from answer import parse_label
    if parse_label(raw.get("text")) is None:
        return "content is not a JSON object with string category/gender/colour/description"
    return "no logprobs for the category value"


def prediction_row(tag: str, item_id: str, model_key: str, res: dict, truth: dict | None = None) -> dict:
    """res = result of post_json(). Builds one predictions.jsonl line (central schema)."""
    status = res.get("status", 0)
    raw = None
    error = res.get("error")
    if error is None and status != 200:
        error = f"HTTP {status}"
    if error is None:
        try:
            resp = json.loads(res.get("body") or b"")
        except ValueError:
            resp = None
            error = "response body is not JSON"
        if resp is not None:
            raw = raw_from_completion(resp)
            error = answer_error(raw)
    answer = to_answer(raw) if raw is not None else None
    row = {
        "tag": tag,
        "id": item_id,
        "model": model_key,
        "request_id": res.get("request_id"),
        "x_upstream": res.get("x_upstream"),
        "t_send": iso_ms(res.get("t_send")),
        "t_recv": iso_ms(res.get("t_recv")),
        "status": status,
        "raw": raw,
        "answer": answer,
    }
    if truth is not None:
        row["truth"] = truth
    row["error"] = error
    return row


# ---------------------------------------------------------------- data
def read_manifest(path: Path) -> list[dict]:
    with open(path, newline="", encoding="utf-8-sig") as f:
        rows = [{k.strip(): (v or "").strip() for k, v in r.items() if k} for r in csv.DictReader(f)]
    if not rows or "id" not in rows[0]:
        raise SystemExit(f"{path}: expected a CSV with columns id,sha256")
    ids = [r["id"] for r in rows]
    if len(set(ids)) != len(ids):
        raise SystemExit(f"{path}: duplicated ids")
    return rows


def find_image(folder: Path, item_id: str) -> Path:
    for ext in ("",) + IMAGE_EXTS + tuple(e.upper() for e in IMAGE_EXTS):
        p = folder / f"{item_id}{ext}"
        if p.is_file():
            return p
    hits = sorted(q for q in folder.glob(f"{item_id}.*") if q.is_file() and q.suffix.lower() != ".csv")
    if hits:
        return hits[0]
    raise SystemExit(f"image for id {item_id!r} not found in {folder}")


def hidden_items(hidden_dir: Path, verify: bool = True) -> list[dict]:
    """[{id, path}] for every manifest row (manifest order)."""
    out = []
    for r in read_manifest(hidden_dir / "manifest.csv"):
        p = find_image(hidden_dir, r["id"])
        if verify and r.get("sha256") and C.sha256_file(p) != r["sha256"].lower():
            raise SystemExit(f"sha256 mismatch for {p} (manifest {r['sha256']})")
        out.append({"id": r["id"], "path": p, "name": p.name})
    return out


def val_items(data_dir: Path, verify: bool = True) -> list[dict]:
    """[{id, path, truth}] from prepare_data.py's val.jsonl (rows 9,000–9,999 only)."""
    recs = C.read_jsonl(data_dir / "val.jsonl")
    C.check_rows(recs, C.VAL_FIRST, C.VAL_LAST, "val")
    out, seen = [], set()
    for rec in recs:
        if rec["id"] in seen:
            raise SystemExit(f"val.jsonl: duplicated id {rec['id']!r}")
        seen.add(rec["id"])
        p = data_dir / rec["file"]
        if verify and rec.get("sha256") and C.sha256_file(p) != rec["sha256"]:
            raise SystemExit(f"sha256 mismatch for {p}")
        truth = {k: rec.get(k) for k in C.FIELDS}
        out.append({"id": str(rec["id"]), "path": p, "name": p.name, "truth": truth})
    return out


def resolve_image_size(cli: int | None, results: Path) -> int:
    cfg = results / "train" / "train-config.json"
    from_cfg = None
    if cfg.is_file():
        try:
            from_cfg = json.loads(cfg.read_text(encoding="utf-8")).get("image_size")
        except ValueError:
            from_cfg = None
    env = os.environ.get("IMAGE_SIZE", "").strip()
    from_env = int(env) if env.isdigit() else None
    size = cli or from_cfg or from_env or C.DEFAULT_IMAGE_SIZE
    for name, v in (("train-config.json image_size", from_cfg), ("env IMAGE_SIZE", from_env)):
        if v and v != size:
            raise SystemExit(f"image_size {size} != {name} {v}: Baseline, trained model and web must use one value")
    return int(size)


def default_prompt_file(results: Path) -> Path:
    for name in ("prompt.md", "system_prompt.txt"):
        p = results / "train" / name
        if p.is_file():
            return p
    return results / "train" / "prompt.md"


def resolve_tag(cli: str | None) -> str:
    tag = (cli or os.environ.get("HW_TAG") or os.environ.get("STUDENT_TAG") or "").strip()
    if not tag:
        raise SystemExit("set HW_TAG (or STUDENT_TAG) or pass --tag")
    return tag


def resolve_nonce(cli: str | None) -> str:
    nonce = (cli or os.environ.get("NONCE") or "").strip()
    if not nonce:
        raise SystemExit("set NONCE (ORDER = sorted by sha256(f'{NONCE}:{id}')) or pass --nonce")
    return nonce


# ---------------------------------------------------------------- network (only called from main)
_OPENER = None


def _opener():
    global _OPENER
    if _OPENER is None:  # ignore http_proxy: the target is always NGINX on this machine
        _OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    return _OPENER


def post_json(url: str, body: bytes, headers: dict, timeout: float = TIMEOUT_S) -> dict:
    """One POST, no retry. Returns {status, request_id, x_upstream, body, t_send, t_recv, error}."""
    req = urllib.request.Request(url, data=body, headers=headers, method="POST")
    out = {"status": 0, "request_id": None, "x_upstream": None, "body": None, "error": None}
    out["t_send"] = time.time()
    resp = None
    try:
        try:
            resp = _opener().open(req, timeout=timeout + 0.001)
        except urllib.error.HTTPError as e:   # non-2xx still carries NGINX headers
            resp = e
        out["status"] = resp.status if hasattr(resp, "status") else resp.code
        out["request_id"] = resp.headers.get("X-Request-Id")
        out["x_upstream"] = resp.headers.get("X-Upstream")
        out["body"] = resp.read()
    except (socket.timeout, TimeoutError):
        out.update(status=0, error=f"timeout > {TIMEOUT_S:g} s")
    except (urllib.error.URLError, ConnectionError, OSError) as e:
        out.update(status=0, error=f"connect: {getattr(e, 'reason', e)}")
    finally:
        if resp is not None:
            try:
                resp.close()
            except Exception:  # noqa: BLE001
                pass
    out["t_recv"] = time.time()
    if out["error"] is None and out["t_recv"] - out["t_send"] > timeout:
        out.update(status=0, error=f"timeout > {TIMEOUT_S:g} s")
    return out


# ---------------------------------------------------------------- main
def parse_args(argv=None):
    ap = argparse.ArgumentParser(description="ShopSnap quality eval through NGINX (DESIGN 5.1/5.2)")
    ap.add_argument("--set", dest="set_name", choices=["hidden", "val"], required=True)
    ap.add_argument("--model", choices=["baseline", "trained"], required=True)
    ap.add_argument("--base-url", default=DEFAULT_BASE_URL, help=f"NGINX (default {DEFAULT_BASE_URL})")
    ap.add_argument("--results", type=Path, default=None, help="results dir (default $HW_RESULTS or ~/hw/results)")
    ap.add_argument("--hidden-dir", type=Path, default=None, help="hidden_eval/ with manifest.csv (default $HW_HIDDEN or ~/hw/hidden_eval)")
    ap.add_argument("--data-dir", type=Path, default=None, help="prepare_data.py output (default $HW_DATA or ~/hw/data/fashion)")
    ap.add_argument("--prompt", type=Path, default=None, help="prompt.md or system_prompt.txt (default <results>/train/prompt.md)")
    ap.add_argument("--image-size", type=int, default=None, help="default: train-config.json image_size, else IMAGE_SIZE, else 384")
    ap.add_argument("--out", type=Path, default=None, help="override the output file")
    ap.add_argument("--concurrency", type=int, default=CONCURRENCY)
    ap.add_argument("--limit", type=int, default=0, help="only the first N items of ORDER (rehearsal)")
    ap.add_argument("--nonce", default=None, help="default $NONCE")
    ap.add_argument("--tag", default=None, help="default $HW_TAG or $STUDENT_TAG")
    ap.add_argument("--api-key", default=None, help="default $AI_API_KEY")
    ap.add_argument("--no-item-name", action="store_true", help="do not send X-Item-Name / X-Attempt")
    ap.add_argument("--force", action="store_true", help="overwrite existing predictions of this set/model")
    ap.add_argument("--dry-run", action="store_true", help="build the requests, send nothing")
    return ap.parse_args(argv)


def main(argv=None) -> int:
    a = parse_args(argv)
    if a.concurrency != CONCURRENCY:
        C.eprint(f"[eval] warning: the protocol says {CONCURRENCY} concurrent requests, using {a.concurrency}")
    results = C.expand(a.results) if a.results else C.default_results()
    tag = resolve_tag(a.tag) if not a.dry_run else (a.tag or os.environ.get("HW_TAG") or os.environ.get("STUDENT_TAG") or "hw-dryrun")
    nonce = resolve_nonce(a.nonce)
    api_key = a.api_key if a.api_key is not None else os.environ.get("AI_API_KEY", "")
    size = resolve_image_size(a.image_size, results)
    system_prompt = P.load_system_prompt(a.prompt or default_prompt_file(results))

    if a.set_name == "hidden":
        hidden_dir = C.expand(a.hidden_dir or os.environ.get("HW_HIDDEN", "~/hw/hidden_eval"))
        items = hidden_items(hidden_dir)
        out = a.out or results / "quality" / OUT_NAMES[("hidden", a.model)]
    else:
        items = val_items(C.expand(a.data_dir) if a.data_dir else C.default_data_dir())
        out = a.out or results / "train" / VAL_OUT_NAME
    by_id = {it["id"]: it for it in items}
    order = order_ids(list(by_id), nonce)
    if a.limit:
        order = order[: a.limit]
    model_name = MODEL_NAMES[a.model]
    url = a.base_url.rstrip("/") + "/v1/chat/completions"
    print(f"[eval] set={a.set_name} model={a.model} ({model_name}) items={len(order)} image_size={size} "
          f"-> {url} · out={out}", flush=True)

    if a.dry_run:
        it = by_id[order[0]]
        body = build_body(system_prompt, image_data_url(it["path"], size), model_name)
        shown = json.loads(json.dumps(body))
        shown["messages"][1]["content"][0]["image_url"]["url"] = shown["messages"][1]["content"][0]["image_url"]["url"][:48] + "…"
        shown["messages"][0]["content"] = shown["messages"][0]["content"][:120] + "…"
        print(json.dumps(shown, ensure_ascii=False, indent=2))
        print(f"[eval] dry-run: first ids in ORDER: {order[:5]}")
        return 0

    # existing output: never silently re-send (central rule: no retries / no duplicates)
    keep: list[dict] = []
    if out.exists() and out.stat().st_size > 0:
        existing = C.read_jsonl(out)
        if a.set_name == "val":
            keep = [r for r in existing if r.get("model") != a.model]
            clash = len(existing) - len(keep)
        else:
            clash = len(existing)
        if clash and not a.force:
            raise SystemExit(f"{out} already has {clash} rows for model={a.model}; pass --force to replace them")
    out.parent.mkdir(parents=True, exist_ok=True)
    if a.set_name == "hidden":
        man = (C.expand(a.hidden_dir or os.environ.get("HW_HIDDEN", "~/hw/hidden_eval"))) / "manifest.csv"
        dst = results / "quality" / "manifest.csv"
        if not dst.exists():
            shutil.copyfile(man, dst)

    lock = threading.Lock()
    done = {"n": 0, "ok": 0, "err": 0}
    fh = open(out, "w", encoding="utf-8")
    for r in keep:
        fh.write(json.dumps(r, ensure_ascii=False) + "\n")
    fh.flush()

    def work(item_id: str) -> None:
        it = by_id[item_id]
        try:
            body = json.dumps(build_body(system_prompt, image_data_url(it["path"], size), model_name)).encode()
            hdrs = request_headers(api_key, None if a.no_item_name else it["name"])
            res = post_json(url, body, hdrs)
        except Exception as e:  # noqa: BLE001 — an unreadable image is a failed item, never a crash
            res = {"status": 0, "error": f"client: {e}", "t_send": time.time(), "t_recv": time.time()}
        row = prediction_row(tag, item_id, a.model, res, it.get("truth"))
        with lock:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")
            fh.flush()
            done["n"] += 1
            done["ok" if row["answer"] is not None else "err"] += 1
            if done["n"] % 20 == 0 or done["n"] == len(order):
                print(f"[eval] {done['n']}/{len(order)} answered={done['ok']} failed={done['err']}", flush=True)

    t0 = time.time()
    try:
        with ThreadPoolExecutor(max_workers=max(1, a.concurrency)) as pool:
            list(pool.map(work, order))   # submitted in ORDER; at most `concurrency` in flight
    finally:
        fh.close()
    print(f"[eval] wrote {out} ({done['n']} rows, {done['err']} failed) in {time.time() - t0:.1f} s")
    if a.set_name == "val":
        import metrics as M
        rows = [r for r in C.read_jsonl(out) if r.get("model") == a.model]
        s = M.rounded(M.accuracy(M.pairs_from_predictions(rows)))
        print(f"[eval] val {a.model}: acc_category={s['acc_category']:.1f} acc_gender={s['acc_gender']:.1f} "
              f"acc_colour={s['acc_colour']:.1f} acc_mean={s['acc_mean']:.1f}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
