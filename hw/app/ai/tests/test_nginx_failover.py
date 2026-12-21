"""Failover regression for the GPU NGINX confs (mock upstreams, needs Docker · skipped without it).

2026-12-21 incident (results/serving/SERVING.md): GPU 1 (8002) was stopped, then ONE connection to GPU 0
(8001) was reset. With `max_fails=1 fail_timeout=30s` NGINX disabled 8001 for 30 s and, 8002 being down,
answered every request with 502 "no live upstreams" (121,239 errors in [40, 90)).

This test replays that sequence against the real conf files: 8002 has no listener (connection refused),
8001 is a mock NGINX server whose /v1/reset closes the connection without a reply (444) and whose
/v1/ok answers 200. After one reset, the following requests must still reach 8001.
The pre-fix settings are run too, to show the test catches the bug.
"""
import re
import shutil
import subprocess
from pathlib import Path

import pytest

NGINX_DIR = Path(__file__).resolve().parents[2] / "nginx"
IMAGE = "nginx:1.27-alpine"
KEY = "0123456789abcdef" * 3  # 48 hex, same length as the real AI_API_KEY (exercises map_hash_bucket_size)
MOCK_GPU0 = """
    server {                                  # test-only mock of vLLM on GPU 0
        listen 127.0.0.1:8001;
        location = /v1/reset { return 444; }  # close without a response = connection reset seen by the proxy
        location /v1/ { return 200 "gpu0\\n"; }
    }
"""
REPLAY = """
nginx -c /t/nginx.conf || exit 9
sleep 0.3
code() { wget -q -S -O /dev/null --header "Authorization: Bearer %s" "http://127.0.0.1:8080/v1/$1" 2>&1 | awk '/HTTP\\//{print $2; exit}'; }
echo "reset $(code reset)"
for i in $(seq 1 20); do echo "ok $(code ok)"; done
""" % KEY


def _docker_ready():
    if not shutil.which("docker"):
        return False
    r = subprocess.run(["docker", "image", "inspect", IMAGE], capture_output=True)
    return r.returncode == 0  # never pull during tests


pytestmark = pytest.mark.skipif(not _docker_ready(), reason=f"needs Docker with {IMAGE} already pulled")


def _prepare(conf_text, tmp_path):
    conf = conf_text.replace("include api_key.conf;", "include /t/api_key.conf;")
    conf = re.sub(r"/root/hw/results/serving/", "/tmp/", conf)
    conf = re.sub(r"\}\s*$", MOCK_GPU0 + "}\n", conf.rstrip())  # mock server inside http {}
    (tmp_path / "nginx.conf").write_text(conf, encoding="utf-8", newline="\n")
    (tmp_path / "api_key.conf").write_text(
        'map $http_authorization $api_key_valid { default 0; "Bearer %s" 1; }\n' % KEY, encoding="utf-8", newline="\n")


def _replay(conf_text, tmp_path):
    _prepare(conf_text, tmp_path)
    r = subprocess.run(["docker", "run", "--rm", "-v", f"{tmp_path}:/t:ro", IMAGE, "sh", "-c", REPLAY],
                       capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stdout + r.stderr
    lines = [ln.split() for ln in r.stdout.splitlines() if ln.startswith(("reset", "ok"))]
    return [c[1] if len(c) > 1 else "none" for c in lines]


def test_one_reset_does_not_disable_last_live_upstream(tmp_path):
    # c3 conf only: c1/c2 have a single upstream, which NGINX never marks down
    codes = _replay((NGINX_DIR / "nginx.gpu.conf").read_text(encoding="utf-8"), tmp_path)
    assert codes[0] == "502", codes          # the reset request itself fails (both upstreams tried)
    assert codes[1:] == ["200"] * 20, codes  # ...but GPU 0 stays in service


def test_pre_fix_settings_reproduce_the_incident(tmp_path):
    text = (NGINX_DIR / "nginx.gpu.conf").read_text(encoding="utf-8")
    text = text.replace("max_fails=3 fail_timeout=10s", "max_fails=1 fail_timeout=30s")
    text = re.sub(r"\n\s*proxy_next_upstream_tries 2;[^\n]*", "", text)
    codes = _replay(text, tmp_path)
    assert codes[1:] == ["502"] * 20, codes  # "no live upstreams" for 30 s, as on 2026-12-21
