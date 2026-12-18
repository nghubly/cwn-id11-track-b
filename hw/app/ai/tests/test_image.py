"""Image pre-processing == web/lib/image.ts resizedDims (Math.round) · DESIGN 5.1 unit test on 60x80 and 49x80."""
import base64
import io

import pytest

import common as C


def js_round_dims(w, h, size):
    """Literal transcription of resizedDims in web/lib/image.ts (Math.round(x) = floor(x + 0.5))."""
    import math
    if w >= h:
        return size, max(1, math.floor(h * size / w + 0.5))
    return max(1, math.floor(w * size / h + 0.5)), size


@pytest.mark.parametrize("w,h,expected", [
    (60, 80, (288, 384)),     # hidden set images
    (49, 80, (235, 384)),     # 49*384/80 = 235.2
    (80, 60, (384, 288)),
    (384, 384, (384, 384)),
    (1000, 1, (384, 1)),      # never 0
])
def test_resized_dims_384(w, h, expected):
    assert C.resized_dims(w, h, 384) == expected == js_round_dims(w, h, 384)


def test_half_rounds_up_like_math_round():
    # 5 * 4 / 8 = 2.5 -> Math.round = 3 (Python's round() would give 2)
    assert C.resized_dims(5, 8, 4) == (3, 4)
    assert C.resized_dims(8, 5, 4) == (4, 3)
    assert round(2.5) == 2   # the trap the implementation must avoid


def test_default_image_size():
    assert C.DEFAULT_IMAGE_SIZE == 384


def test_bad_sizes():
    with pytest.raises(ValueError):
        C.resized_dims(0, 80, 384)


@pytest.mark.parametrize("w,h", [(60, 80), (49, 80)])
def test_data_url_has_resized_jpeg(w, h):
    PIL = pytest.importorskip("PIL.Image")
    import run_eval as E
    img = PIL.new("RGBA", (w, h), (200, 30, 30, 128))
    url = E.image_data_url(img, 384)
    assert url.startswith("data:image/jpeg;base64,")
    out = PIL.open(io.BytesIO(base64.b64decode(url.split(",", 1)[1])))
    assert out.format == "JPEG" and out.mode == "RGB"
    assert out.size == C.resized_dims(w, h, 384)


def test_prepare_image_round_trip_size():
    PIL = pytest.importorskip("PIL.Image")
    img = PIL.new("RGB", (60, 80), (10, 20, 30))
    assert C.prepare_image(img, 384).size == (288, 384)
