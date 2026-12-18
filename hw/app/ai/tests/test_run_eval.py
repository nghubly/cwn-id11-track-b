"""run_eval.py helpers (no server): ORDER, request body per DESIGN 5.1, prediction rows per central schema."""
import hashlib
import json

import pytest

import common as C
import run_eval as E

ANS = '{"category": "Apparel", "gender": "Men", "colour": "Black", "description": "Black tee"}'


def test_order_ids():
    ids = ["f3a91c0d", "00aa", "zz9", "b"]
    got = E.order_ids(ids, "k7m2qx9d4tza")
    assert got == sorted(ids, key=lambda i: hashlib.sha256(f"k7m2qx9d4tza:{i}".encode()).hexdigest())
    assert sorted(got) == sorted(ids)


def test_body_design_5_1():
    b = E.build_body("SYS", "data:image/jpeg;base64,AAA", E.MODEL_NAMES["trained"])
    assert b == {
        "model": "trained",
        "messages": [
            {"role": "system", "content": "SYS"},
            {"role": "user", "content": [
                {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64,AAA"}},
                {"type": "text", "text": "Label this product."},
            ]},
        ],
        "temperature": 0, "max_tokens": 160, "logprobs": True, "top_logprobs": 1, "stream": False,
    }
    s = E.build_body("SYS", "u", E.MODEL_NAMES["baseline"], stream=True)
    assert s["model"] == "Qwen/Qwen3-VL-2B-Instruct" and s["stream"] is True
    assert s["stream_options"] == {"include_usage": True}


def test_headers():
    h = E.request_headers("sekret", "kA_f90_d100 a.jpg")
    assert h["Authorization"] == "Bearer sekret" and h["X-Item-Name"] == "kA_f90_d100%20a.jpg" and h["X-Attempt"] == "1"
    assert "Authorization" not in E.request_headers("", None)


def resp_ok(content=ANS):
    vs = content.index("Apparel")
    toks = [content[:vs], "Apparel", content[vs + 7:]]
    return json.dumps({"choices": [{"message": {"content": content},
                                    "logprobs": {"content": [{"token": t, "logprob": -0.05 if t == "Apparel" else 0}
                                                             for t in toks]}}],
                       "usage": {"completion_tokens": 20}}).encode()


def res(status=200, body=None, error=None):
    return {"status": status, "request_id": "5b1e0c7a9d2f4e6b8a1c3d5e7f901234", "x_upstream": "127.0.0.1:8001",
            "body": body, "t_send": 1797754530.123, "t_recv": 1797754530.171, "error": error}


def test_prediction_row_ok():
    row = E.prediction_row("hw-11b-abc123", "f3a9", "trained", res(body=resp_ok()), truth={"category": "Apparel"})
    assert list(row) == ["tag", "id", "model", "request_id", "x_upstream", "t_send", "t_recv", "status", "raw",
                         "answer", "truth", "error"]
    assert row["t_send"] == "2026-12-20T08:15:30.123Z" and row["t_recv"] == "2026-12-20T08:15:30.171Z"
    assert row["raw"] == {"text": ANS, "logprobs": [{"token": "Apparel", "logprob": -0.05}], "completion_tokens": 20}
    assert row["answer"] == {"category": "Apparel", "gender": "Men", "colour": "Black", "conf_pct": 95, "desc_len": 9}
    assert row["error"] is None


def test_prediction_row_failures():
    r500 = E.prediction_row("t", "x", "baseline", res(500, b'{"error":{}}'))
    assert r500["status"] == 500 and r500["answer"] is None and r500["error"] == "HTTP 500" and r500["raw"] is None
    r0 = E.prediction_row("t", "x", "baseline", {**res(0), "request_id": None, "x_upstream": None,
                                                  "error": "timeout > 60 s"})
    assert r0["status"] == 0 and r0["error"].startswith("timeout") and r0["request_id"] is None
    sorry = json.dumps({"choices": [{"message": {"content": "Sorry."}}]}).encode()
    bad = E.prediction_row("t", "x", "trained", res(body=sorry))
    assert bad["status"] == 200 and bad["answer"] is None and bad["raw"]["text"] == "Sorry." and "JSON" in bad["error"]
    nolp = E.prediction_row("t", "x", "trained", res(body=json.dumps({"choices": [{"message": {"content": ANS}}]}).encode()))
    assert nolp["answer"] is None and "logprobs" in nolp["error"]
    assert "truth" not in nolp


def test_out_names():
    assert E.OUT_NAMES[("hidden", "baseline")] == "baseline_predictions.jsonl"
    assert E.OUT_NAMES[("hidden", "trained")] == "predictions.jsonl"
    assert E.VAL_OUT_NAME == "val_predictions.jsonl"
    assert E.CONCURRENCY == 4 and E.DEFAULT_BASE_URL == "http://127.0.0.1:8080" and E.TIMEOUT_S == 60.0


def test_hidden_items_and_manifest(tmp_path):
    PIL = pytest.importorskip("PIL.Image")
    rows = []
    for i in ("aa11", "bb22"):
        p = tmp_path / f"{i}.jpg"
        PIL.new("RGB", (60, 80)).save(p)
        rows.append(f"{i},{C.sha256_file(p)}")
    (tmp_path / "manifest.csv").write_text("id,sha256\n" + "\n".join(rows) + "\n")
    items = E.hidden_items(tmp_path)
    assert [it["id"] for it in items] == ["aa11", "bb22"] and items[0]["name"] == "aa11.jpg"
    (tmp_path / "manifest.csv").write_text("id,sha256\naa11,deadbeef\n")
    with pytest.raises(SystemExit):
        E.hidden_items(tmp_path)


def test_image_size_resolution(tmp_path, monkeypatch):
    monkeypatch.delenv("IMAGE_SIZE", raising=False)
    assert E.resolve_image_size(None, tmp_path) == 384
    (tmp_path / "train").mkdir()
    (tmp_path / "train" / "train-config.json").write_text('{"image_size": 448}')
    assert E.resolve_image_size(None, tmp_path) == 448
    monkeypatch.setenv("IMAGE_SIZE", "384")
    with pytest.raises(SystemExit):
        E.resolve_image_size(None, tmp_path)
