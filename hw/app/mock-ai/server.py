"""Deterministic OpenAI-compatible mock used by the ShopSnap dispatcher."""

import asyncio
import json
import math
import os
import re
import time
import uuid
from typing import Any, AsyncIterator
from urllib.parse import unquote

from fastapi import FastAPI, Header, Request
from fastapi.responses import JSONResponse, StreamingResponse

app = FastAPI()

ITEM_RE = re.compile(r"^k([ACFP])_f(\d+)_d(\d+)")
CATEGORIES = {
    "A": "Apparel",
    "C": "Accessories",
    "F": "Footwear",
    "P": "Personal Care",
}
DESCRIPTION_SEED = "ShopSnapMockItem"


def parse_item_name(raw_name: str) -> tuple[str, int, int, str]:
    name = unquote(raw_name or "")
    match = ITEM_RE.match(name)
    if not match:
        return "A", 90, 100, name
    kind, f_text, d_text = match.groups()
    f, d = int(f_text), int(d_text)
    if f > 100 or d > 2000:
        return "A", 90, 100, name
    return kind, f, d, name


def make_result(kind: str, f: int, d: int) -> tuple[str, list[dict[str, Any]]]:
    category = CATEGORIES[kind]
    description = (DESCRIPTION_SEED * ((d + len(DESCRIPTION_SEED) - 1) // len(DESCRIPTION_SEED)))[:d]
    content = json.dumps(
        {
            "category": category,
            "gender": "Unisex",
            "colour": "Black",
            "description": description,
        },
        ensure_ascii=False,
    )  # default separators -> {"category": "...", "gender": ...} exactly as DESIGN 7 part 3 shows
    # Keep these three spans adjacent so concatenating token values reproduces content.
    prefix = '{"category": "'
    suffix = content[len(prefix) + len(category) :]
    category_logprob = 0.0 if f == 100 else math.log((f + 0.5) / 100.0)
    tokens = [
        {"token": prefix, "logprob": 0.0, "top_logprobs": [{"token": prefix, "logprob": 0.0}]},
        {
            "token": category,
            "logprob": category_logprob,
            "top_logprobs": [{"token": category, "logprob": category_logprob}],
        },
        {"token": suffix, "logprob": 0.0, "top_logprobs": [{"token": suffix, "logprob": 0.0}]},
    ]
    return content, tokens


def completion_payload(model: str, content: str, tokens: list[dict[str, Any]], completion_id: str) -> dict[str, Any]:
    return {
        "id": completion_id,
        "object": "chat.completion",
        "created": int(time.time()),
        "model": model,
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", "content": content},
                "logprobs": {"content": tokens},
                "finish_reason": "stop",
            }
        ],
        "usage": {"prompt_tokens": 1, "completion_tokens": 3, "total_tokens": 4},
    }


async def delayed() -> None:
    delay_ms = max(0, int(os.getenv("MOCK_DELAY_MS", "200")))
    if delay_ms:
        await asyncio.sleep(delay_ms / 1000)


@app.post("/v1/chat/completions")
async def chat_completions(
    request: Request,
    x_item_name: str = Header(default="", alias="X-Item-Name"),
    x_attempt: str = Header(default="", alias="X-Attempt"),
) -> Any:
    body = await request.json()
    kind, f, d, item_name = parse_item_name(x_item_name)
    await delayed()

    if "poison" in item_name.lower() or ("fail2" in item_name.lower() and (not x_attempt.isdigit() or int(x_attempt) <= 2)):
        return JSONResponse(status_code=500, content={"error": {"message": "mock failure", "type": "server_error"}})

    content, tokens = make_result(kind, f, d)
    model = str(body.get("model", "trained"))
    completion_id = "chatcmpl-" + uuid.uuid4().hex
    payload = completion_payload(model, content, tokens, completion_id)
    if not body.get("stream", False):
        return JSONResponse(payload)

    async def events() -> AsyncIterator[str]:
        # One content chunk carries the answer/logprobs; the final usage chunk follows
        # the OpenAI include_usage convention and has an empty choices array.
        first = {
            "id": completion_id,
            "object": "chat.completion.chunk",
            "created": payload["created"],
            "model": model,
            "choices": [
                {
                    "index": 0,
                    "delta": {"role": "assistant", "content": content},
                    "logprobs": {"content": tokens},
                    "finish_reason": None,
                }
            ],
        }
        yield "data: " + json.dumps(first, ensure_ascii=False, separators=(",", ":")) + "\n\n"
        final = {
            "id": completion_id,
            "object": "chat.completion.chunk",
            "created": payload["created"],
            "model": model,
            "choices": [{"index": 0, "delta": {}, "logprobs": None, "finish_reason": "stop"}],
        }
        yield "data: " + json.dumps(final, separators=(",", ":")) + "\n\n"
        if body.get("stream_options", {}).get("include_usage"):
            usage = {
                "id": completion_id,
                "object": "chat.completion.chunk",
                "created": payload["created"],
                "model": model,
                "choices": [],
                "usage": payload["usage"],
            }
            yield "data: " + json.dumps(usage, separators=(",", ":")) + "\n\n"
        yield "data: [DONE]\n\n"

    return StreamingResponse(events(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}
