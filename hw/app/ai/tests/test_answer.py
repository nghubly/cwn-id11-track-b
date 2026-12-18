"""answer.py == web/lib/answer.ts · same samples as web/tests/answer.test.ts (+ a few Python-only edge cases)."""
import json
import math

import pytest

from answer import (DESC_LEN_CAP, category_logprobs, category_range, js_trim, parse_label,
                    raw_from_completion, to_answer)

ANS1 = ('{"category": "Apparel", "gender": "Men", "colour": "Navy Blue", '
        '"description": "Navy blue men\'s round neck cotton T-shirt."}')
ANS2 = '{"category": "Personal Care", "gender": "Women", "colour": "Pink", "description": "Pink lipstick"}'


def completion(tokens, completion_tokens=None):
    ct = len(tokens) if completion_tokens is None else completion_tokens
    return {
        "choices": [{
            "index": 0,
            "message": {"role": "assistant", "content": "".join(t["token"] for t in tokens)},
            "logprobs": {"content": [{**t, "top_logprobs": []} for t in tokens]},
            "finish_reason": "stop",
        }],
        "usage": {"prompt_tokens": 412, "completion_tokens": ct, "total_tokens": 412 + ct},
    }


def tokenize(text, cuts, lp):
    pts = [0, *cuts, len(text)]
    return [{"token": text[pts[i]:pts[i + 1]], "logprob": lp.get(text[pts[i]:pts[i + 1]], -0.5)}
            for i in range(len(pts) - 1)]


def T(token, logprob):
    return {"token": token, "logprob": logprob}


# ---- toAnswer · TEST-DATA section 3
def test_tc_ans_1():
    a = to_answer({"text": ANS1, "logprobs": [T("App", -0.02), T("arel", -0.01)]})
    assert a == {"category": "Apparel", "gender": "Men", "colour": "Navy Blue", "conf_pct": 97, "desc_len": 42}


def test_tc_ans_2():
    a = to_answer({"text": ANS2, "logprobs": [T(" Personal", -0.3), T(" Care", -0.18)]})
    assert a == {"category": "Personal Care", "gender": "Women", "colour": "Pink", "conf_pct": 61, "desc_len": 13}


def test_tc_ans_3_missing_fields():
    assert to_answer({"text": '{"category": "Footwear", "gender": "Men"}', "logprobs": [T("Foot", -0.1)]}) is None


def test_tc_ans_4_not_json():
    assert to_answer({"text": "Sorry, I cannot label this image.", "logprobs": [T("x", 0)]}) is None


def test_tc_ans_5_trim_and_negative_zero():
    text = '{"category": "  Apparel  ", "gender": "Men", "colour": "Black", "description": "  abc  "}'
    a = to_answer({"text": text, "logprobs": [T("  Apparel  ", -0.0)]})
    assert a == {"category": "Apparel", "gender": "Men", "colour": "Black", "conf_pct": 100, "desc_len": 3}


# ---- toAnswer · other inputs
def test_non_string_field():
    text = '{"category": "Apparel", "gender": "Men", "colour": 3, "description": "x"}'
    assert to_answer({"text": text, "logprobs": [T("Apparel", 0)]}) is None


def test_array_null_json():
    assert to_answer({"text": "[1,2]", "logprobs": [T("a", 0)]}) is None
    assert to_answer({"text": "null", "logprobs": [T("a", 0)]}) is None
    assert to_answer(None) is None


def test_no_category_tokens():
    assert to_answer({"text": ANS1, "logprobs": []}) is None


def test_non_finite_logprob():
    assert to_answer({"text": ANS1, "logprobs": [T("Apparel", math.nan)]}) is None
    assert to_answer({"text": ANS1, "logprobs": [T("Apparel", math.inf)]}) is None
    assert to_answer({"text": ANS1, "logprobs": [{"token": "Apparel"}]}) is None   # Number(undefined) = NaN


def test_positive_sum_capped():
    assert to_answer({"text": ANS1, "logprobs": [T("Apparel", 0.2)]})["conf_pct"] == 100
    assert to_answer({"text": ANS1, "logprobs": [T("Apparel", 800.0)]})["conf_pct"] == 100   # exp overflow


def test_very_negative_sum():
    assert to_answer({"text": ANS1, "logprobs": [T("Apparel", -50)]})["conf_pct"] == 0


def test_desc_len_code_points_and_cap():
    def t(d):
        return json.dumps({"category": "Apparel", "gender": "Men", "colour": "Red", "description": d},
                          ensure_ascii=False, separators=(",", ":"))
    lp = [T("Apparel", 0)]
    assert to_answer({"text": t("เสื้อยืด"), "logprobs": lp})["desc_len"] == 8
    assert to_answer({"text": t("😀😀 "), "logprobs": lp})["desc_len"] == 2
    assert to_answer({"text": t("x" * 2500), "logprobs": lp})["desc_len"] == DESC_LEN_CAP == 2000
    # escaped surrogate pair = 1 code point, like [...s] in JS
    assert to_answer({"text": t("x").replace('"x"', '"\\ud83d\\ude00"'), "logprobs": lp})["desc_len"] == 1


@pytest.mark.parametrize("f", range(101))
def test_mock_logprob_gives_exact_conf_pct(f):
    lp = 0.0 if f == 100 else math.log((f + 0.5) / 100)
    assert to_answer({"text": ANS1, "logprobs": [T("Apparel", lp)]})["conf_pct"] == f


# ---- parseLabel
def test_parse_label():
    assert parse_label(ANS2) == {"category": "Personal Care", "gender": "Women", "colour": "Pink",
                                 "description": "Pink lipstick"}
    assert parse_label('{"category": "A"}') is None
    assert parse_label(42) is None


def test_parse_label_js_json_semantics():
    good = '{"category": "A", "gender": "B", "colour": "C", "description": "D"'
    assert parse_label(good + ', "x": NaN}') is None          # JSON.parse rejects NaN / Infinity
    assert parse_label(good + ', "x": Infinity}') is None
    assert parse_label("﻿" + good + "}") is None          # BOM is not JSON whitespace
    assert parse_label(good + ', "category": "Z"}')["category"] == "Z"   # last duplicate wins


def test_js_trim_set():
    assert js_trim("﻿  x 　 ") == "x"
    assert js_trim("\x1cx\x1f") == "\x1cx\x1f"   # Python str.strip() would remove these, JS trim() does not


# ---- categoryRange / categoryLogprobs · DESIGN 5.2 step 2
def test_category_range_basic():
    vs, ve = category_range(ANS1)
    assert ANS1[vs:ve] == "Apparel"
    s2, e2 = category_range(ANS2)
    assert ANS2[s2:e2] == "Personal Care"


def test_category_not_first_nested_escaped():
    text = ('{ "gender":"Men" , "meta": {"category": "X", "a": [1, "}"]}, "note": "say \\"category\\"", '
            '"category" : "Foot\\"wear", "colour": "Red"}')
    vs, ve = category_range(text)
    assert text[vs:ve] == 'Foot\\"wear'


def test_category_last_occurrence_wins():
    text = '{"category": "First", "gender": "Men", "category": "Second"}'
    vs, ve = category_range(text)
    assert text[vs:ve] == "Second"


def test_category_range_null_cases():
    assert category_range('{"gender": "Men"}') is None
    assert category_range("hello") is None
    assert category_range('{"category": 5}') is None


def test_keeps_every_overlapping_token():
    head = '{"category":'
    cuts = [2, 10, len(head), len(head) + 5, len(head) + 9, len(head) + 11]
    toks = tokenize(ANS1, cuts, {' "App': -0.02, "arel": -0.01})
    assert [t["token"] for t in toks][3:6] == [' "App', "arel", '",']
    assert category_logprobs(ANS1, toks) == [T(' "App', -0.02), T("arel", -0.01)]


def test_token_straddling_closing_quote():
    vs = ANS2.index("Personal")
    toks = tokenize(ANS2, [vs, vs + 8, vs + 14], {})
    assert toks[2]["token"] == ' Care"'
    assert [t["token"] for t in category_logprobs(ANS2, toks)] == ["Personal", ' Care"']


def test_tokens_not_reproducing_text():
    assert category_logprobs(ANS1, [T('{"cat', 0), T("XX", 0)]) is None
    assert category_logprobs(ANS1, [T('{"category": "App', 0)]) is None


def test_tokens_after_value_not_checked():
    head = ANS1[: ANS1.index("Apparel")]
    toks = [T(head, 0), T("Apparel", -0.1), T("�", 0)]
    assert category_logprobs(ANS1, toks) == [T("Apparel", -0.1)]


# ---- rawFromCompletion + toAnswer (full upstream response)
def test_tc_ans_1_vllm_style():
    vs = ANS1.index("Apparel")
    toks = tokenize(ANS1, [2, 10, 12, vs - 1, vs, vs + 3, vs + 7, vs + 9], {"App": -0.02, "arel": -0.01})
    raw = raw_from_completion(completion(toks, 31))
    assert raw["text"] == ANS1
    assert raw["completion_tokens"] == 31
    assert raw["logprobs"] == [T("App", -0.02), T("arel", -0.01)]
    assert to_answer(raw) == {"category": "Apparel", "gender": "Men", "colour": "Navy Blue", "conf_pct": 97,
                              "desc_len": 42}


def test_tc_ans_2_vllm_style():
    vs = ANS2.index("Personal")
    toks = tokenize(ANS2, [vs - 1, vs + 8, vs + 13], {'"Personal': -0.3, " Care": -0.18})
    raw = raw_from_completion(completion(toks))
    assert [t["token"] for t in raw["logprobs"]] == ['"Personal', " Care"]
    assert to_answer(raw)["conf_pct"] == 61


def test_tc_ans_4_raw_kept_answer_null():
    raw = raw_from_completion(completion([T("Sorry, I cannot label this image.", -1)]))
    assert raw["text"] == "Sorry, I cannot label this image."
    assert raw["logprobs"] == []
    assert to_answer(raw) is None


def test_no_logprobs_in_response():
    raw = raw_from_completion({"choices": [{"message": {"content": ANS1}}], "usage": {"completion_tokens": 30}})
    assert raw["logprobs"] == []
    assert raw["completion_tokens"] == 30
    assert to_answer(raw) is None


def test_no_choices_or_content():
    assert raw_from_completion({}) is None
    assert raw_from_completion(None) is None
    assert raw_from_completion({"choices": [{"message": {"content": None}}]}) is None


def test_mock_ai_shape_round_trip():
    """The exact response mock-ai/server.py builds (3 tokens) gives conf_pct == f and desc_len == d."""
    for cat, f, d in (("Apparel", 90, 100), ("Personal Care", 40, 250), ("Footwear", 100, 0)):
        desc = ("ShopSnapMockItem" * 200)[:d]
        head = '{"category": "'
        rest = f'", "gender": "Unisex", "colour": "Black", "description": "{desc}"}}'
        lp = 0.0 if f == 100 else math.log((f + 0.5) / 100)
        raw = raw_from_completion(completion([T(head, 0), T(cat, lp), T(rest, 0)], 3))
        assert to_answer(raw) == {"category": cat, "gender": "Unisex", "colour": "Black", "conf_pct": f, "desc_len": d}
