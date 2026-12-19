"""summarize.py pure functions · central 'การวัด Serving' definitions · NFR-01 · NFR-03."""
import pytest

import summarize as S
from loadgen import iso_ms

T0 = 1_797_000_000.0   # some epoch second (2026-12)


def req(t_start, ttft=0.2, dur=2.0, ct=40, status=200, broken=False, error=None, user=0, n=1, run=1,
        config="c1", level_start=T0):
    t_first = None if ttft is None else t_start + ttft
    t_end = None if dur is None else t_start + dur
    return {"tag": "hw-11b-x", "config": config, "n": n, "run": run, "user": user, "item_id": "a",
            "level_start": iso_ms(level_start), "t_start": iso_ms(t_start), "t_first": iso_ms(t_first),
            "t_end": iso_ms(t_end), "status": status, "completion_tokens": ct, "stream_broken": broken,
            "error": error, "request_id": None, "x_upstream": None}


# ---- percentile
def test_nearest_rank_examples():
    xs = list(range(1, 21))            # 20 values
    assert S.percentile_nearest(xs, 0.95) == 19
    assert S.percentile_nearest(xs, 0.05) == 1
    assert S.percentile_nearest(list(reversed(xs)), 0.95) == 19   # sorts first
    assert S.percentile_nearest([7], 0.95) == 7 and S.percentile_nearest([7], 0.05) == 7
    assert S.percentile_nearest([], 0.95) is None
    assert S.percentile_nearest(list(range(1, 101)), 0.95) == 95
    assert S.percentile_nearest(list(range(1, 101)), 0.05) == 5
    assert S.percentile_nearest(list(range(1, 22)), 0.95) == 20   # ceil(19.95) = 20
    assert S.percentile_nearest(list(range(1, 22)), 0.05) == 2    # ceil(1.05) = 2


# ---- per request
def test_ttft_and_speed():
    r = req(T0 + 11, ttft=0.25, dur=2.25, ct=41)
    assert S.ttft_ms(r) == pytest.approx(250.0)
    assert S.speed_tps(r) == pytest.approx(40 / 2.0)
    r2 = req(T0 + 11, ttft=0.1, dur=0.1, ct=3)          # t_end == t_first -> divide by 0.001
    assert S.speed_tps(r2) == pytest.approx(2 / 0.001)


@pytest.mark.parametrize("kw,err", [
    ({}, False),
    ({"status": 500}, True),
    ({"status": 0, "ttft": None, "dur": None, "error": "timeout > 60 s"}, True),
    ({"broken": True, "error": "stream ended before [DONE]"}, True),
    ({"ct": 1}, True),
    ({"ct": None}, True),
    ({"ct": 2}, False),
])
def test_is_error(kw, err):
    assert S.is_error(req(T0 + 11, **kw)) is err


# ---- level
def test_counting_window_and_stats():
    recs = [req(T0 + 9.999)]                                   # warm-up -> not counted
    recs += [req(T0 + 10 + i * 0.5, ttft=0.1 + i * 0.001) for i in range(100)]   # counted
    recs += [req(T0 + 70.0)]                                   # after the window -> not counted
    recs += [req(T0 + 69.999, dur=30.0)]                       # starts inside, ends later -> counted
    st = S.level_stats(recs, iso_ms(T0))
    assert st["requests"] == 101 and st["errors"] == 0
    assert st["throughput_rps"] == pytest.approx(101 / 60, abs=1e-4)
    assert st["tokens_per_s"] == pytest.approx(101 * 40 / 60, abs=1e-4)
    assert st["pass"] is True


def test_slo_boundaries():
    assert S.slo_pass(100, 0, 2000.0, 15.0) is True
    assert S.slo_pass(100, 0, 2000.001, 15.0) is False
    assert S.slo_pass(100, 0, 1999.0, 14.999) is False
    assert S.slo_pass(100, 1, 100.0, 50.0) is False          # 1.0 % is not < 1 %
    assert S.slo_pass(101, 1, 100.0, 50.0) is True           # 0.99 %
    assert S.slo_pass(0, 0, None, None) is False
    assert S.slo_pass(10, 10, None, None) is False           # every request failed


def test_error_rate_and_percentiles_use_successes_only():
    recs = [req(T0 + 10 + i * 0.1) for i in range(199)]
    recs.append(req(T0 + 30, status=503, ttft=None, dur=0.01, error="HTTP 503"))
    st = S.level_stats(recs, T0)
    assert st["requests"] == 200 and st["errors"] == 1 and st["error_rate_pct"] == 0.5 and st["pass"] is True
    recs.append(req(T0 + 31, status=503, ttft=None, dur=0.01, error="HTTP 503"))
    st = S.level_stats(recs, T0)
    assert st["errors"] == 2 and st["pass"] is True           # 2 / 201 = 0.995 %
    recs.append(req(T0 + 32, ct=1))
    st = S.level_stats(recs, T0)
    assert st["errors"] == 3 and st["requests"] == 202 and st["pass"] is False   # 1.49 %


def test_slow_ttft_fails_level():
    recs = [req(T0 + 10 + i * 0.1, ttft=0.5) for i in range(94)]
    recs += [req(T0 + 20 + i * 0.1, ttft=2.5) for i in range(6)]    # 6 % slow -> p95 is slow
    st = S.level_stats(recs, T0)
    assert st["ttft_p95_ms"] == pytest.approx(2500.0) and st["pass"] is False


def test_slow_speed_fails_level():
    recs = [req(T0 + 10 + i * 0.1, ttft=0.1, dur=2.1, ct=41) for i in range(90)]     # 20 tok/s
    recs += [req(T0 + 20 + i * 0.1, ttft=0.1, dur=4.1, ct=41) for i in range(10)]    # 10 tok/s
    st = S.level_stats(recs, T0)
    assert st["speed_p5_tps"] == pytest.approx(10.0) and st["pass"] is False


# ---- capacity / N_f / stop rule
def test_capacity():
    lv = [{"n": 1, "run": 1, "pass": True}, {"n": 2, "run": 1, "pass": True}, {"n": 4, "run": 1, "pass": False},
          {"n": 8, "run": 1, "pass": True}, {"n": 16, "run": 1, "pass": False}, {"n": 16, "run": 2, "pass": True}]
    assert S.capacity(lv) == 8                    # first run of 16 failed; run 2 is ignored
    assert S.capacity([{"n": 1, "run": 1, "pass": False}]) == 0
    assert S.capacity([]) == 0


@pytest.mark.parametrize("cap,nf", [(0, 1), (1, 1), (2, 1), (3, 1), (4, 2), (5, 2), (64, 32), (128, 64), (512, 256)])
def test_failover_users(cap, nf):
    assert S.failover_users(cap) == nf


def test_should_stop():
    assert S.should_stop([True, True]) is False
    assert S.should_stop([True, False]) is False
    assert S.should_stop([False, True, False]) is False
    assert S.should_stop([True, False, False]) is True
    assert S.should_stop([False]) is False


def test_next_run():
    recs = [{"config": "c1", "n": 4, "run": 1}, {"config": "c1", "n": 4, "run": 2}, {"config": "c2", "n": 4, "run": 1}]
    assert S.next_run(recs, "c1", 4) == 3
    assert S.next_run(recs, "c1", 8) == 1
    assert S.next_run(recs, "c3", 4) == 1


# ---- failover windows
def test_failover_windows():
    stop = T0 + 30.2
    fo = dict(config="failover", n=2, level_start=T0)
    recs = [
        req(T0 + 1, **fo),                                              # 0_30 ok
        req(T0 + 5, status=500, error="HTTP 500", dur=0.1, **fo),      # 0_30 error
        req(T0 + 29.5, dur=2.0, broken=True, error="stream ended before [DONE]", **fo),  # started < 30, ended after stop
        req(T0 + 29.9, dur=0.2, **fo),                                  # ended before stop -> 0_30
        req(T0 + 29.0, status=0, ttft=None, dur=None, error="timeout > 60 s", **fo),     # never ended -> 30_40
        req(T0 + 30.0, status=502, error="HTTP 502", dur=0.1, **fo),   # 30_40
        req(T0 + 39.999, **fo),                                         # 30_40 ok
        req(T0 + 40.0, **fo),                                           # 40_90 ok
        req(T0 + 89.999, **fo),                                         # 40_90 ok
        req(T0 + 90.0, status=500, error="HTTP 500", **fo),             # outside -> ignored
    ]
    assert S.failover_window(recs[2], T0, stop) == "30_40"
    assert S.failover_window(recs[3], T0, stop) == "0_30"
    st = S.failover_stats(recs, iso_ms(T0), iso_ms(stop), n_users=2)
    assert (st["errors_0_30"], st["errors_30_40"], st["errors_40_90"]) == (1, 3, 0)
    assert (st["stream_broken_0_30"], st["stream_broken_30_40"], st["stream_broken_40_90"]) == (0, 1, 0)
    assert st["requests"] == 9 and st["pass"] is True and st["n_users"] == 2
    recs.append(req(T0 + 45, status=502, error="HTTP 502", dur=0.1, **fo))
    st = S.failover_stats(recs, T0, stop, n_users=2)
    assert st["errors_40_90"] == 1 and st["pass"] is False


# ---- whole summary
def test_summarize_end_to_end():
    recs = []
    for cfg, ok_levels in (("c1", {1}), ("c2", {1, 2, 4}), ("c3", {1, 2, 4, 8})):
        ls = T0
        for n in (1, 2, 4, 8, 16):
            slow = n not in ok_levels
            for i in range(50):
                recs.append(req(ls + 10 + i, ttft=3.0 if slow else 0.3, config=cfg, n=n, level_start=ls, user=i % n))
            ls += 100
    stop = T0 + 10_000 + 30.1
    for i in range(80):
        t = T0 + 10_000 + i
        recs.append(req(t, config="failover", n=4, level_start=T0 + 10_000, user=i % 4))
    timeline = {"t0_utc": iso_ms(T0 + 10_000), "stop_utc": iso_ms(stop), "n_users": 4}
    s = S.summarize(recs, timeline)
    assert (s["c1"]["capacity"], s["c2"]["capacity"], s["c3"]["capacity"]) == (1, 4, 8)
    assert [lv["n"] for lv in s["c2"]["levels"]] == [1, 2, 4, 8, 16]
    assert set(s["c2"]["levels"][0]) >= {"n", "run", "requests", "error_rate_pct", "throughput_rps", "pass",
                                         "ttft_p95_ms", "speed_p5_tps", "tokens_per_s"}
    assert s["failover_n_users_expected"] == 4
    f = s["failover"]
    assert f["n_users"] == 4 and f["pass"] is True and f["errors_40_90"] == 0
    assert {"errors_0_30", "errors_30_40", "stream_broken_0_30", "stream_broken_30_40", "stream_broken_40_90"} <= set(f)
    assert s["slo"]["ttft_p95_ms_max"] == 2000.0 and s["slo"]["speed_p5_tps_min"] == 15.0


def test_failover_rerun_never_replaces_the_first_run(tmp_path):
    """README: hw_checker uses the first run → run 1 keeps failover_timeline.json and the summary."""
    from loadgen import timeline_out
    main = tmp_path / "failover_timeline.json"
    assert timeline_out(main, T0) == main
    main.write_text("{}", encoding="utf-8")
    again = timeline_out(main, T0 + 600)
    assert again != main and again.name.startswith("failover_timeline.rerun-") and again.suffix == ".json"
    first = [req(T0 + i, config="failover", n=4, level_start=T0, user=i % 4) for i in range(80)]
    rerun = [req(T0 + 600 + i, config="failover", n=4, run=2, level_start=T0 + 600, error="http_502", status=502)
             for i in range(40, 80)]                                       # the re-run fails late
    timeline = {"t0_utc": iso_ms(T0), "stop_utc": iso_ms(T0 + 30.1), "n_users": 4, "run": 1}
    assert S.summarize(first + rerun, timeline)["failover"]["pass"] is True


def test_parse_iso():
    assert S.parse_iso("2026-12-20T08:15:30.123Z") == pytest.approx(1797754530.123)
    assert S.parse_iso(None) is None
    assert S.parse_iso(iso_ms(T0 + 0.0004)) == T0
