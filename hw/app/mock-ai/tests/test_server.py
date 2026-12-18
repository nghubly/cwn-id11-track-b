"""mock-ai contract tests · DESIGN 7 part 3 · DESIGN 5.1/5.2 · FR-12 · TC-NGX-5."""
import json
import math
from urllib.parse import quote

import pytest
from fastapi.testclient import TestClient

import server

CATS = {"A": "Apparel", "C": "Accessories", "F": "Footwear", "P": "Personal Care"}
SEED = "ShopSnapMockItem"
BODY = {
    "model": "trained",
    "messages": [
        {"role": "system", "content": "sys"},
        {"role": "user", "content": [
            {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64,AAAA"}},
            {"type": "text", "text": "Label this product."},
        ]},
    ],
    "temperature": 0,
    "max_tokens": 160,
    "logprobs": True,
    "top_logprobs": 1,
    "stream": False,
}


@pytest.fixture(scope="module")
def client():
    with TestClient(server.app) as c:
        yield c


def post(client, name, attempt=None, **body):
    headers = {"X-Item-Name": quote(name, safe="")}
    if attempt is not None:
        headers["X-Attempt"] = str(attempt)
    return client.post("/v1/chat/completions", json={**BODY, **body}, headers=headers)


def expected_desc(d):
    return (SEED * (d // len(SEED) + 2))[:d]


def conf_pct(tokens, content):
    """DESIGN 5.2: sum the logprobs of tokens overlapping the category value."""
    vs = content.index('"category": "') + len('"category": "')
    ve = content.index('"', vs)
    pos, s = 0, 0.0
    for t in tokens:
        start, end = pos, pos + len(t["token"])
        if start < ve and end > vs:
            s += t["logprob"]
        pos = end
    return min(100, math.floor(math.exp(s) * 100))


def check_ok(resp, cat, f, d):
    assert resp.status_code == 200, resp.text
    data = resp.json()
    choice = data["choices"][0]
    content = choice["message"]["content"]
    desc = expected_desc(d)
    # exact text as DESIGN 7 part 3 shows it
    assert content == (f'{{"category": "{cat}", "gender": "Unisex", "colour": "Black", '
                       f'"description": "{desc}"}}')
    obj = json.loads(content)
    assert obj == {"category": cat, "gender": "Unisex", "colour": "Black", "description": desc}
    assert len(obj["description"]) == d and obj["description"] == obj["description"].strip()
    tokens = choice["logprobs"]["content"]
    assert len(tokens) == 3
    assert "".join(t["token"] for t in tokens) == content
    assert tokens[1]["token"] == cat
    assert tokens[0]["logprob"] == 0 and tokens[2]["logprob"] == 0
    assert conf_pct(tokens, content) == f
    assert data["usage"]["completion_tokens"] == 3
    assert choice["finish_reason"] == "stop"
    return data


@pytest.mark.parametrize("letter", list("ACFP"))
def test_category_letters(client, letter):
    check_ok(post(client, f"k{letter}_f60_d250.jpg"), CATS[letter], 60, 250)


@pytest.mark.parametrize("name,cat,f,d", [
    ("kA_f90_d100_a.jpg", "Apparel", 90, 100),        # suffix after the pattern is ignored
    ("kP_f40_d100.png", "Personal Care", 40, 100),
    ("kA_f90_d20", "Apparel", 90, 20),                # no extension
    ("kA_f90_d2000.jpg", "Apparel", 90, 2000),        # d at the cap
    ("kA_f0_d0.jpg", "Apparel", 0, 0),
    ("kC_f100_d1.jpg", "Accessories", 100, 1),
    ("kF_f007_d016.jpg", "Footwear", 7, 16),          # leading zeros
    ("kA_f90_d100 copy (1).jpg", "Apparel", 90, 100),  # needs URL-encoding
])
def test_names(client, name, cat, f, d):
    check_ok(post(client, name), cat, f, d)


@pytest.mark.parametrize("name", [
    "shirt.jpg", "", "เสื้อยืด.jpg", "kX_f50_d50.jpg", "xkA_f50_d50.jpg", "ka_f50_d50.jpg",
    "kA_f101_d100.jpg", "kA_f90_d2001.jpg", "kP_f101_d5.jpg", "kC_f5_d9999.jpg", "kA_f_d100.jpg",
])
def test_defaults(client, name):
    check_ok(post(client, name), "Apparel", 90, 100)


def test_missing_header_is_default(client):
    resp = client.post("/v1/chat/completions", json=BODY)
    check_ok(resp, "Apparel", 90, 100)


def test_header_is_url_decoded(client):
    # %5F is "_" : only the decoded name matches the regex
    resp = client.post("/v1/chat/completions", json=BODY, headers={"X-Item-Name": "kF%5Ff60%5Fd30.jpg"})
    check_ok(resp, "Footwear", 60, 30)


def test_every_conf_pct(client):
    for f in range(101):
        check_ok(post(client, f"kA_f{f}_d100.jpg"), "Apparel", f, 100)


def test_make_result_all_f_d():
    for f in range(101):
        content, tokens = server.make_result("P", f, 20)
        assert conf_pct(tokens, content) == f
    for d in (0, 1, 15, 16, 17, 31, 32, 33, 199, 200, 201, 1999, 2000):
        content, tokens = server.make_result("A", 90, d)
        assert json.loads(content)["description"] == expected_desc(d)
        assert "".join(t["token"] for t in tokens) == content


@pytest.mark.parametrize("attempt", [None, 1, 2, 3, 7])
def test_poison_always_500(client, attempt):
    resp = post(client, "kA_f90_d100_poison.jpg", attempt=attempt)
    assert resp.status_code == 500


def test_poison_500_in_stream_mode(client):
    assert post(client, "poison.jpg", stream=True).status_code == 500


def test_fail2(client):
    name = "kC_f70_d50_fail2.jpg"
    assert post(client, name, attempt=1).status_code == 500
    assert post(client, name, attempt=2).status_code == 500
    check_ok(post(client, name, attempt=3), "Accessories", 70, 50)
    # independent of history: attempt 3 again is still fine, attempt 1 again still fails
    check_ok(post(client, name, attempt=3), "Accessories", 70, 50)
    assert post(client, name, attempt=1).status_code == 500


def test_fail2_default_name(client):
    assert post(client, "fail2.jpg", attempt=2).status_code == 500
    check_ok(post(client, "fail2.jpg", attempt=3), "Apparel", 90, 100)


def test_model_echoed(client):
    data = check_ok(post(client, "kA_f90_d100.jpg", model="Qwen/Qwen3-VL-2B-Instruct"), "Apparel", 90, 100)
    assert data["model"] == "Qwen/Qwen3-VL-2B-Instruct"
    assert data["id"].startswith("chatcmpl-")


def read_sse(client, name, **body):
    with client.stream("POST", "/v1/chat/completions", json={**BODY, "stream": True, **body},
                       headers={"X-Item-Name": quote(name)}) as resp:
        assert resp.status_code == 200
        assert resp.headers["content-type"].startswith("text/event-stream")
        lines = [ln for ln in resp.iter_lines() if ln]
    assert all(ln.startswith("data: ") for ln in lines)
    return [ln[len("data: "):] for ln in lines]


def test_stream_with_usage(client):
    events = read_sse(client, "kP_f60_d250.jpg", stream_options={"include_usage": True})
    assert events[-1] == "[DONE]"
    assert events.count("[DONE]") == 1
    chunks = [json.loads(e) for e in events[:-1]]
    assert len(chunks) >= 2
    assert all(c["object"] == "chat.completion.chunk" for c in chunks)
    text = "".join((ch.get("delta") or {}).get("content") or "" for c in chunks for ch in c["choices"])
    assert json.loads(text) == {"category": "Personal Care", "gender": "Unisex", "colour": "Black",
                                "description": expected_desc(250)}
    tokens = [t for c in chunks for ch in c["choices"] for t in ((ch.get("logprobs") or {}).get("content") or [])]
    assert "".join(t["token"] for t in tokens) == text
    assert conf_pct(tokens, text) == 60
    usage = [c["usage"] for c in chunks if c.get("usage")]
    assert len(usage) == 1 and usage[0]["completion_tokens"] == 3
    assert chunks[-1]["choices"] == [] and chunks[-1]["usage"]["completion_tokens"] >= 2
    assert any(ch.get("finish_reason") == "stop" for c in chunks for ch in c["choices"])


def test_stream_without_usage(client):
    events = read_sse(client, "kA_f90_d100.jpg")
    assert events[-1] == "[DONE]"
    chunks = [json.loads(e) for e in events[:-1]]
    assert len(chunks) >= 2
    assert not any(c.get("usage") for c in chunks)


def test_stream_fail2(client):
    with client.stream("POST", "/v1/chat/completions", json={**BODY, "stream": True},
                       headers={"X-Item-Name": "fail2.jpg", "X-Attempt": "1"}) as resp:
        assert resp.status_code == 500


def test_health(client):
    assert client.get("/health").json() == {"status": "ok"}


def test_delay_env(client, monkeypatch):
    import time
    monkeypatch.setenv("MOCK_DELAY_MS", "150")
    t = time.monotonic()
    check_ok(post(client, "kA_f90_d100.jpg"), "Apparel", 90, 100)
    assert time.monotonic() - t >= 0.14
