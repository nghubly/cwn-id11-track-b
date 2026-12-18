"""Unit tests for results_table.rows (run: python3 -m pytest -q hw/test/tools)."""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import results_table as rt  # noqa: E402


def spec(title: str, status: str, ms: int = 1000, err: str = "") -> dict:
    res = {"status": status, "duration": ms}
    if err:
        res["error"] = {"message": err}
    return {"title": title, "tests": [{"results": [res]}]}


def report(*specs: dict) -> dict:
    return {"suites": [{"suites": [{"specs": list(specs)}]}]}


def by_id(rep: dict) -> dict:
    return {r[0]: r for r in rt.rows(rep)}


def test_same_id_twice_keeps_worse_result_and_adds_time():
    rs = by_id(report(spec("TC-R1-7 · a.jpg", "failed", 1000, "boom"), spec("TC-R1-7 · b.jpg", "passed", 2000)))
    assert rs["TC-R1-7"][1] == "failed"
    assert rs["TC-R1-7"][2] == 3.0
    assert rs["TC-R1-7"][3] == "boom"


def test_same_id_failure_in_second_test_is_not_hidden():
    rs = by_id(report(spec("TC-MOCK-3 · a", "passed"), spec("TC-MOCK-3 · b", "failed", err="bad")))
    assert rs["TC-MOCK-3"][1] == "failed"
    assert rs["TC-MOCK-3"][3] == "bad"


def test_multi_id_title_gives_one_row_per_id_and_first_id_wins_later_mention():
    rs = by_id(report(spec("TC-AUTH-1 · TC-AUTH-2 · smoke", "passed"), spec("TC-AUTH-2 · own", "failed", err="x")))
    assert set(rs) == {"TC-AUTH-1", "TC-AUTH-2"}
    # TC-AUTH-2 is the first id of the second test → that test's (worse) result counts
    assert rs["TC-AUTH-2"][1] == "failed"
    # a later test that only mentions an id (not first) does not override it
    rs2 = by_id(report(spec("TC-G9-1 · own", "passed"), spec("TC-G10-1 · TC-G9-1 · also", "failed")))
    assert rs2["TC-G9-1"][1] == "passed"


def test_rows_sorted_naturally():
    ids = [r[0] for r in rt.rows(report(spec("TC-R1-10", "passed"), spec("TC-R1-2", "passed")))]
    assert ids == ["TC-R1-2", "TC-R1-10"]
