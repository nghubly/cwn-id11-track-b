"""loadgen.py: pure parsers + the asyncio client against an in-process loopback SSE server (no external network)."""
import asyncio
import json
import types

import pytest

import loadgen as L
import summarize as S


# ---- pure helpers
def test_item_for_order():
    order = ["a", "b", "c"]
    assert [L.item_for(order, 0, j) for j in range(4)] == ["a", "b", "c", "a"]
    assert [L.item_for(order, 2, j) for j in range(3)] == ["c", "a", "b"]


def test_levels_default():
    assert list(S.LEVELS) == [1, 2, 4, 8, 16, 32, 64, 128, 256, 512]
    assert L.parse_levels("1,2, 4") == [1, 2, 4]


def test_iso_ms():
    assert L.iso_ms(1797754530.1234) == "2026-12-20T08:15:30.123Z"
    assert L.iso_ms(1797754530.9996) == "2026-12-20T08:15:31.000Z"
    assert L.iso_ms(None) is None


def chunked(*parts: bytes) -> bytes:
    return b"".join(b"%x\r\n%s\r\n" % (len(p), p) for p in parts) + b"0\r\n\r\n"


def test_chunked_decoder_any_split():
    body = chunked(b"data: {}\n\n", b"hello", b"x" * 300)
    for step in (1, 2, 3, 7, 64, len(body)):
        d = L.ChunkedDecoder()
        out = b"".join(d.feed(body[i:i + step]) for i in range(0, len(body), step))
        assert out == b"data: {}\n\nhello" + b"x" * 300 and d.done


def test_sse_parser():
    p = L.SSEParser()
    evs = p.feed(b'data: {"a":1}\n\ndata: {"b"')
    assert evs == ['{"a":1}']
    evs = p.feed(b':2}\r\n\r\n: comment\n\ndata:[DONE]\n\n')
    assert evs == ['{"b":2}', "[DONE]"]


def test_chunk_has_text():
    assert not L.chunk_has_text({"choices": [{"delta": {"role": "assistant", "content": ""}}]})
    assert L.chunk_has_text({"choices": [{"delta": {"content": "{"}}]})
    assert not L.chunk_has_text({"choices": [], "usage": {"completion_tokens": 5}})


def test_finalize_rounds_and_derives():
    rec = {"status": 200, "error": None, "stream_broken": False, "completion_tokens": 21,
           "t_start": 1797754530.0004, "t_first": 1797754530.2504, "t_end": 1797754531.2504}
    out = L.finalize(dict(rec))
    assert out["t_start"] == "2026-12-20T08:15:30.000Z" and out["t_first"] == "2026-12-20T08:15:30.250Z"
    assert out["ttft_ms"] == pytest.approx(250.0) and out["speed_tps"] == pytest.approx(20.0)
    bad = L.finalize({**rec, "status": 500, "error": "HTTP 500"})
    assert bad["ttft_ms"] is None and bad["speed_tps"] is None


# ---- client vs loopback server
def sse_chunks(ct=3, text="{\"category\": \"Apparel\"}"):
    head = {"choices": [{"index": 0, "delta": {"role": "assistant", "content": ""}}]}
    body = {"choices": [{"index": 0, "delta": {"content": text}}]}
    fin = {"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]}
    usage = {"choices": [], "usage": {"prompt_tokens": 1, "completion_tokens": ct, "total_tokens": ct + 1}}
    return [b"data: " + json.dumps(x).encode() + b"\n\n" for x in (head, body, fin, usage)] + [b"data: [DONE]\n\n"]


async def serve(mode):
    async def handle(reader, writer):
        head = await reader.readuntil(b"\r\n\r\n")
        length = int([ln for ln in head.decode().split("\r\n") if ln.lower().startswith("content-length")][0].split(":")[1])
        await reader.readexactly(length)
        if mode == "500":
            writer.write(b"HTTP/1.1 500 Internal Server Error\r\nContent-Length: 5\r\nX-Request-Id: abc\r\n"
                         b"X-Upstream: 127.0.0.1:8002\r\n\r\nerror")
        elif mode == "slow":
            await asyncio.sleep(2)
        else:
            writer.write(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n"
                         b"X-Request-Id: 0123456789abcdef0123456789abcdef\r\nX-Upstream: 127.0.0.1:8001\r\n\r\n")
            parts = sse_chunks(ct=1 if mode == "ct1" else 3)
            if mode == "broken":
                parts = parts[:2]
            for p in parts:
                writer.write(b"%x\r\n%s\r\n" % (len(p), p))
                await writer.drain()
                await asyncio.sleep(0.01)
            if mode != "broken":
                writer.write(b"0\r\n\r\n")
        await writer.drain()
        writer.close()

    server = await asyncio.start_server(handle, "127.0.0.1", 0)
    return server, server.sockets[0].getsockname()[1]


async def one(mode, timeout=5.0):
    server, port = await serve(mode)
    async with server:
        return await L.stream_request("127.0.0.1", port, "/v1/chat/completions", b"{}", {"Authorization": "Bearer k"},
                                      timeout)


def test_stream_ok():
    r = asyncio.run(one("ok"))
    assert r["status"] == 200 and r["error"] is None and r["stream_broken"] is False
    assert r["completion_tokens"] == 3
    assert r["request_id"] == "0123456789abcdef0123456789abcdef" and r["x_upstream"] == "127.0.0.1:8001"
    assert r["t_start"] <= r["t_first"] <= r["t_end"]
    assert r["t_end"] - r["t_first"] >= 0.02   # the text chunk, not the empty opening chunk, sets t_first


def test_stream_broken():
    r = asyncio.run(one("broken"))
    assert r["status"] == 200 and r["stream_broken"] is True and r["error"]
    assert S.is_error(L.finalize(r))


def test_http_500_keeps_headers():
    r = asyncio.run(one("500"))
    assert r["status"] == 500 and r["error"] == "HTTP 500" and r["request_id"] == "abc"
    assert r["x_upstream"] == "127.0.0.1:8002" and r["stream_broken"] is False


def test_timeout():
    r = asyncio.run(one("slow", timeout=0.3))
    assert r["status"] == 0 and r["error"].startswith("timeout") and r["t_end"] is None


def test_completion_tokens_below_2_is_error():
    r = asyncio.run(one("ct1"))
    assert r["status"] == 200 and r["error"].startswith("completion_tokens")


def test_connect_refused():
    async def go():
        server, port = await serve("ok")
        server.close()
        await server.wait_closed()
        return await L.stream_request("127.0.0.1", port, "/v1/chat/completions", b"{}", {}, 2.0)
    r = asyncio.run(go())
    assert r["status"] == 0 and r["error"].startswith("connect")


def test_runner_level_closed_loop(tmp_path):
    async def go():
        server, port = await serve("ok")
        async with server:
            a = types.SimpleNamespace(base_url=f"http://127.0.0.1:{port}", api_key="k", no_item_name=False, timeout=5.0)
            order = ["id0", "id1", "id2"]
            r = L.Runner(a, order, {i: b"{}" for i in order}, {i: i + ".jpg" for i in order}, "hw-11b-test",
                         tmp_path / "raw.jsonl")
            ls = L.round_ms(__import__("time").time())
            recs = await r.level("c1", 2, 1, 0.4, ls)
            r.fh.close()
            return ls, recs
    ls, recs = asyncio.run(go())
    lines = [json.loads(x) for x in (tmp_path / "raw.jsonl").read_text().splitlines()]
    assert len(lines) == len(recs) >= 4
    for u in (0, 1):
        mine = [x["item_id"] for x in lines if x["user"] == u]
        assert mine == [L.item_for(["id0", "id1", "id2"], u, j) for j in range(len(mine))]
    x = lines[0]
    assert {"tag", "config", "n", "run", "user", "item_id", "level_start", "t_start", "t_first", "t_end", "status",
            "request_id", "x_upstream", "completion_tokens", "stream_broken", "error", "ttft_ms", "speed_tps"} <= set(x)
    assert x["config"] == "c1" and x["n"] == 2 and x["level_start"] == L.iso_ms(ls)
    st = S.level_stats(lines, ls, warmup=0.0, measure=0.4)
    assert st["errors"] == 0 and st["requests"] == len(lines)
