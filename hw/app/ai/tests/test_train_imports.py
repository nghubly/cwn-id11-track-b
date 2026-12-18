"""ai/train modules that do not need torch import fine on a CPU box; the prompt matches DESIGN 5.1."""
import importlib
import sys

import pytest


@pytest.mark.parametrize("name", ["common", "prompt", "prepare_data", "train"])
def test_import_without_torch(name):
    assert importlib.import_module(name) is not None


def test_no_torch_loaded_at_import():
    for name in ("common", "prompt", "prepare_data", "train", "answer", "metrics", "run_eval", "summarize", "loadgen"):
        importlib.import_module(name)
    assert "torch" not in sys.modules
    assert "vllm" not in sys.modules


def test_prompt_messages_shape():
    P = importlib.import_module("prompt")
    sp = P.build_system_prompt(P.SAMPLE_LABELS)
    for v in P.SAMPLE_LABELS["category"]:
        assert v in sp
    msgs = P.build_messages(sp, "data:image/jpeg;base64,AAA")
    assert msgs[0] == {"role": "system", "content": sp}
    assert msgs[1]["content"][0] == {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64,AAA"}}
    assert msgs[1]["content"][1] == {"type": "text", "text": "Label this product."}


def test_common_constants():
    C = importlib.import_module("common")
    assert (C.TRAIN_FIRST, C.TRAIN_LAST, C.VAL_FIRST, C.VAL_LAST) == (1000, 8999, 9000, 9999)
    assert C.MAX_TOKENS == 160 and C.USER_TEXT == "Label this product." and C.BASE_MODEL == "Qwen/Qwen3-VL-2B-Instruct"
    assert C.seed_from_nonce("k7m2qx9d4tza") == int(__import__("hashlib").sha256(b"k7m2qx9d4tza").hexdigest()[:8], 16)


def test_parse_answer_agrees_with_to_answer_acceptance():
    C = importlib.import_module("common")
    A = importlib.import_module("answer")
    samples = ['{"category": " Apparel ", "gender": "Men", "colour": "Black", "description": "x"}',
               '{"category": "Apparel", "gender": "Men"}', "nope", "[1]",
               '{"category": "A", "gender": "B", "colour": "C", "description": 5}']
    for s in samples:
        a, b = C.parse_answer(s), A.parse_label(s)
        assert (a is None) == (b is None)
        if a:
            assert a == b


@pytest.mark.parametrize("script", ["train", "prepare_data", "prompt"])
def test_help_runs(script, capsys):
    mod = importlib.import_module(script)
    with pytest.raises(SystemExit) as e:
        mod.parse_args(["--help"])
    assert e.value.code == 0
