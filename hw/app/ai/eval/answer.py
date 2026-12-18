"""Model output -> answer (DESIGN 5.2). Faithful port of web/lib/answer.ts; keep both in sync.

    raw_from_completion(resp) -> {"text", "logprobs", "completion_tokens"} | None   (what predictions store as `raw`)
    to_answer(raw)            -> {"category", "gender", "colour", "conf_pct", "desc_len"} | None (None = not a success)
    parse_label(text)         -> the 4 string fields, trimmed | None
    category_range(text)      -> (vs, ve) of the `category` string value (last occurrence wins, like JSON.parse) | None
    category_logprobs(text, tokens) -> tokens overlapping [vs, ve) | None

JS semantics reproduced on purpose: JSON.parse (no NaN / Infinity), String.prototype.trim (JS whitespace set),
Number(...) coercion of logprobs, `[...s].length` (code points), Math.floor(Math.exp(sum) * 100) capped to 0..100.
Pure stdlib · no network · importable anywhere.
"""
from __future__ import annotations

import json
import math
from typing import Any

DESC_LEN_CAP = 2000  # == DESC_LEN_CAP in web/lib/rules.ts
FIELDS = ("category", "gender", "colour", "description")

_MISSING = object()

# ECMAScript WhiteSpace + LineTerminator (what String.prototype.trim removes)
_JS_WS = frozenset(
    "\u0009\u000b\u000c  ﻿"
    "\u000a\u000d  "
    "              　"
)


def js_trim(s: str) -> str:
    i, j = 0, len(s)
    while i < j and s[i] in _JS_WS:
        i += 1
    while j > i and s[j - 1] in _JS_WS:
        j -= 1
    return s[i:j]


def _reject_constant(name: str):
    raise ValueError(f"invalid JSON constant {name}")


def js_json_parse(text: str) -> Any:
    """json.loads restricted to what JSON.parse accepts (raises ValueError otherwise)."""
    return json.loads(text, parse_constant=_reject_constant)


def js_number(v: Any = _MISSING) -> float:
    """JS Number(v) for the value types that can come out of a JSON response."""
    if v is _MISSING:
        return math.nan  # Number(undefined)
    if v is None:
        return 0.0  # Number(null)
    if isinstance(v, bool):
        return 1.0 if v else 0.0
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        s = js_trim(v)
        if s == "":
            return 0.0
        if s in ("Infinity", "+Infinity"):
            return math.inf
        if s == "-Infinity":
            return -math.inf
        low = s.lower()
        if "inf" in low or "nan" in low or "_" in s:
            return math.nan  # Python float() accepts these, JS Number() does not
        try:
            if low.startswith(("0x", "0o", "0b")):
                return float(int(s, 0))
            return float(s)
        except ValueError:
            return math.nan
    return math.nan  # objects / arrays (close enough: Number([]) is 0, never produced by vLLM)


def js_string(v: Any = _MISSING) -> str:
    """String(v ?? '')."""
    if v is _MISSING or v is None:
        return ""
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, float) and v.is_integer() and abs(v) < 1e21:
        return str(int(v))
    return str(v)


def parse_label(text: Any) -> dict | None:
    """JSON.parse(text) with the 4 string fields (trimmed) · otherwise None."""
    if not isinstance(text, str):
        return None
    try:
        obj = js_json_parse(text)
    except (ValueError, RecursionError):
        return None
    if not isinstance(obj, dict):
        return None
    for k in FIELDS:
        if not isinstance(obj.get(k), str):
            return None
    return {k: js_trim(obj[k]) for k in FIELDS}


# ---------------------------------------------------------------------------
# Locating the `category` value inside raw text
# ---------------------------------------------------------------------------

def _skip_ws(s: str, i: int) -> int:
    while i < len(s) and s[i] in " \t\n\r":
        i += 1
    return i


def _scan_string(s: str, i: int) -> int:
    """s[i] is the opening quote · returns index just after the closing quote, or -1."""
    i += 1
    while i < len(s):
        c = s[i]
        if c == "\\":
            i += 2
        elif c == '"':
            return i + 1
        else:
            i += 1
    return -1


def _scan_value(s: str, i: int) -> int:
    """Skip any JSON value starting at i · returns index after it, or -1."""
    c0 = s[i] if i < len(s) else ""
    if c0 == '"':
        return _scan_string(s, i)
    if c0 in ("{", "["):
        depth = 0
        while i < len(s):
            c = s[i]
            if c == '"':
                i = _scan_string(s, i)
                if i < 0:
                    return -1
                continue
            if c in "{[":
                depth += 1
            elif c in "}]":
                depth -= 1
                if depth == 0:
                    return i + 1
            i += 1
        return -1
    while i < len(s) and s[i] not in ",}] \t\n\r":
        i += 1
    return i


def _at(s: str, i: int) -> str:
    return s[i] if 0 <= i < len(s) else ""


def category_range(text: str) -> tuple[int, int] | None:
    """Character range [vs, ve) of the `category` string value (between its quotes) in a top-level
    JSON object. The last occurrence wins, like JSON.parse."""
    if not isinstance(text, str):
        return None
    i = _skip_ws(text, 0)
    if _at(text, i) != "{":
        return None
    i = _skip_ws(text, i + 1)
    found: tuple[int, int] | None = None
    while i < len(text) and text[i] != "}":
        if text[i] != '"':
            return found
        key_end = _scan_string(text, i)
        if key_end < 0:
            return found
        try:
            key = js_json_parse(text[i:key_end])
        except ValueError:
            return found
        i = _skip_ws(text, key_end)
        if _at(text, i) != ":":
            return found
        i = _skip_ws(text, i + 1)
        v_start = i
        v_end = _scan_value(text, i)
        if v_end < 0:
            return found
        if key == "category" and _at(text, v_start) == '"':
            found = (v_start + 1, v_end - 1)
        i = _skip_ws(text, v_end)
        if _at(text, i) == ",":
            i = _skip_ws(text, i + 1)
    return found


def category_logprobs(text: str, tokens) -> list[dict] | None:
    """Tokens whose [start, end) overlaps the category value range.
    The joined tokens must reproduce the text at least up to the end of the value."""
    rng = category_range(text)
    if rng is None:
        return None
    vs, ve = rng
    out: list[dict] = []
    pos = 0
    for t in tokens:
        if pos >= ve:
            break
        t = t if isinstance(t, dict) else {}
        tok = js_string(t.get("token", _MISSING))
        start, end = pos, pos + len(tok)
        if not text.startswith(tok, start):
            return None
        if start < ve and end > vs:
            out.append({"token": tok, "logprob": js_number(t.get("logprob", _MISSING))})
        pos = end
    if pos < ve:
        return None
    return out


def raw_from_completion(resp: Any) -> dict | None:
    """OpenAI / vLLM chat completion (stream: false) -> raw. None when there is no message content."""
    if not isinstance(resp, dict):
        return None
    choices = resp.get("choices")
    choice = choices[0] if isinstance(choices, list) and choices else None
    if not isinstance(choice, dict):
        return None
    message = choice.get("message")
    text = message.get("content") if isinstance(message, dict) else None
    if not isinstance(text, str):
        return None
    lp = choice.get("logprobs")
    content = lp.get("content") if isinstance(lp, dict) else None
    tokens: list[dict] = []
    if isinstance(content, list):
        for c in content:
            c = c if isinstance(c, dict) else {}
            tokens.append({"token": js_string(c.get("token", _MISSING)), "logprob": js_number(c.get("logprob", _MISSING))})
    usage = resp.get("usage")
    ct = usage.get("completion_tokens") if isinstance(usage, dict) else None
    if isinstance(ct, bool) or not isinstance(ct, (int, float)):
        ct = None
    picked = category_logprobs(text, tokens)
    return {"text": text, "logprobs": picked if picked is not None else [], "completion_tokens": ct}


def to_answer(raw: Any) -> dict | None:
    """raw -> answer · None = not a success (G5).
    conf_pct = min(100, floor(exp(sum logprob) * 100)) · desc_len = code points of description.trim(), capped."""
    if not raw or not isinstance(raw, dict):
        return None
    label = parse_label(raw.get("text"))
    if label is None:
        return None
    lps = raw.get("logprobs")
    if not isinstance(lps, list) or len(lps) == 0:
        return None
    total = 0.0
    for t in lps:
        lp = js_number(t.get("logprob", _MISSING) if isinstance(t, dict) else _MISSING)
        if not math.isfinite(lp):
            return None
        total += lp
    try:  # a sum of finite terms may still overflow to +/-inf, exactly like JS
        e = math.exp(total)
    except OverflowError:
        e = math.inf
    conf_pct = 100 if e * 100 >= 100 else max(0, math.floor(e * 100))
    desc_len = min(DESC_LEN_CAP, len(label["description"]))
    return {
        "category": label["category"],
        "gender": label["gender"],
        "colour": label["colour"],
        "conf_pct": conf_pct,
        "desc_len": desc_len,
    }
