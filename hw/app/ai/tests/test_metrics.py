"""metrics.py · PROBLEM 6 worked example · TEST-DATA section 6."""
import pytest

import metrics as M

TRUTH = {"category": "Apparel", "gender": "Men", "colour": "Navy Blue"}


def ans(cat=True, gen=True, col=True):
    return {"category": "Apparel" if cat else "Footwear", "gender": "Men" if gen else "Women",
            "colour": "Navy Blue" if col else "Red", "conf_pct": 90, "desc_len": 10}


def test_problem_example():
    pairs = [(ans(1, 1, 1), TRUTH), (ans(1, 1, 0), TRUTH), (ans(1, 0, 1), TRUTH), (ans(0, 1, 0), TRUTH)]
    r = M.rounded(M.accuracy(pairs))
    assert r == {"acc_category": 75.0, "acc_gender": 75.0, "acc_colour": 50.0, "acc_mean": 66.7, "n": 4}
    assert M.acc_mean(pairs) == 66.7
    assert M.accuracy(pairs)["acc_mean"] == pytest.approx(200 / 3)   # mean of UNROUNDED values


def test_null_answer_counts_wrong_everywhere():
    pairs = [(ans(), TRUTH), (None, TRUTH)]
    r = M.rounded(M.accuracy(pairs))
    assert r["acc_category"] == r["acc_gender"] == r["acc_colour"] == r["acc_mean"] == 50.0


def test_case_insensitive_and_trimmed():
    a = {"category": " apparel ", "gender": "MEN", "colour": "navy blue"}
    assert M.acc_mean([(a, TRUTH)]) == 100.0


def test_empty():
    assert M.acc_mean([]) == 0.0


def test_mean_uses_unrounded_parts():
    # 1/3, 2/3, 2/3 correct of 3 -> 33.33 + 66.67 + 66.67 = 166.67 / 3 = 55.555 -> 55.6
    t = TRUTH
    pairs = [(ans(1, 1, 1), t), (ans(0, 1, 1), t), (ans(0, 0, 0), t)]
    assert M.acc_mean(pairs) == 55.6


def test_rows_by_model():
    rows = [
        {"id": "1", "model": "baseline", "answer": ans(0, 0, 0), "truth": TRUTH},
        {"id": "1", "model": "trained", "answer": ans(), "truth": TRUTH},
        {"id": "2", "model": "trained", "answer": None, "truth": TRUTH},
    ]
    s = M.scores_by_model(rows)
    assert s["baseline"]["acc_mean"] == 0.0 and s["baseline"]["n"] == 1
    assert s["trained"]["acc_mean"] == 50.0 and s["trained"]["n"] == 2
    with pytest.raises(ValueError):
        M.pairs_from_predictions([{"id": "x", "model": "trained", "answer": None}])
