#!/usr/bin/env bash
set -Eeuo pipefail

# Run on the GPU host from any working directory. Override these paths through
# the environment when the training output is stored elsewhere.
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
REPO_DIR="$(cd -- "$APP_DIR/.." && pwd)"
RESULTS_DIR="${RESULTS_DIR:-$REPO_DIR/results}"
TRAIN_CONFIG="${TRAIN_CONFIG:-$RESULTS_DIR/train/train-config.json}"
ADAPTER_DIR="${ADAPTER_DIR:-$RESULTS_DIR/train/adapter}"
BASE_MODEL="${BASE_MODEL:-Qwen/Qwen3-VL-2B-Instruct}"
VLLM_BIN="${VLLM_BIN:-vllm}"
NGINX_BIN="${NGINX_BIN:-nginx}"
NGINX_CONF_DIR="${NGINX_CONF_DIR:-$APP_DIR/nginx}"
PID_DIR="${PID_DIR:-/tmp/shopsnap-vllm}"
LOG_DIR="${LOG_DIR:-$RESULTS_DIR/serving}"
PORT0="${PORT0:-8001}"
PORT1="${PORT1:-8002}"
GPU0="${GPU0:-0}"
GPU1="${GPU1:-1}"
# Requests are ~1k tokens (system prompt + one 384 px image + max_tokens 160); without a limit vLLM sizes
# for the model's full context and may refuse to start on a 24 GB card. Extra vLLM flags: VLLM_EXTRA_ARGS.
MAX_MODEL_LEN="${MAX_MODEL_LEN:-4096}"
VLLM_EXTRA_ARGS="${VLLM_EXTRA_ARGS:-}"

usage() {
  echo "Usage: $0 {c1|c2|c3|stop-gpu <0|1>|kill-gpu <0|1>}" >&2
  echo "  stop-gpu: SIGTERM, up to 10 s to drain, then SIGKILL (switching configurations)" >&2
  echo "  kill-gpu: SIGKILL at once (failover test: README stops GPU 1 at second 30 ±2 s)" >&2
  exit 2
}

die() { echo "cluster.sh: $*" >&2; exit 1; }

[[ $# -ge 1 ]] || usage
MODE="$1"
mkdir -p "$PID_DIR" "$LOG_DIR"

read_lora_rank() {
  if [[ -n "${MAX_LORA_RANK:-}" ]]; then
    printf '%s\n' "$MAX_LORA_RANK"
    return
  fi
  [[ -f "$TRAIN_CONFIG" ]] || die "missing $TRAIN_CONFIG (or set MAX_LORA_RANK)"
  command -v python3 >/dev/null || die "python3 is required to read train-config.json"
  python3 - "$TRAIN_CONFIG" <<'PY'
import json, sys
with open(sys.argv[1], encoding="utf-8") as f:
    value = json.load(f).get("lora_rank")
if not isinstance(value, int) or value < 1:
    raise SystemExit("train-config.json must contain a positive integer lora_rank")
print(value)
PY
}

# Each vLLM runs in its own process group (setsid in start_gpu) and is always stopped as a group:
# vLLM's EngineCore child holds the GPU memory, and killing only the API server can leave it running.
# A killed process stays a zombie when PID 1 of the container does not reap orphans (sleep, some
# Vast.ai entrypoints), and `kill -0` still succeeds on it, so liveness ignores zombies (ps STAT Z).
alive() { kill -0 "$1" 2>/dev/null && [[ "$(ps -o stat= -p "$1" 2>/dev/null | cut -c1)" != Z ]]; }
group_alive() {
  kill -0 -- "-$1" 2>/dev/null || return 1
  local states
  states="$(ps -eo pgid=,stat= 2>/dev/null | awk -v g="$1" '$1 == g { print substr($2, 1, 1) }')" || return 0
  [[ -z "$states" ]] && return 0             # ps cannot list groups here: trust kill -0
  grep -qv '^Z$' <<<"$states"
}

# stop_gpu <0|1> [now]: "now" = SIGKILL at once; otherwise SIGTERM, up to 10 s to drain, then SIGKILL.
stop_gpu() {
  local gpu="$1" how="${2:-graceful}" pidfile="$PID_DIR/gpu-$1.pid"
  [[ "$gpu" == 0 || "$gpu" == 1 ]] || die "GPU must be 0 or 1"
  [[ -f "$pidfile" ]] || return 0
  local pid
  pid="$(cat "$pidfile")"
  if group_alive "$pid"; then
    if [[ "$how" != now ]]; then
      kill -TERM -- "-$pid" 2>/dev/null || true
      for _ in {1..20}; do
        group_alive "$pid" || break
        sleep 0.5
      done
    fi
    kill -KILL -- "-$pid" 2>/dev/null || true
    for _ in {1..20}; do   # wait until the group is gone, so the GPU memory is free before returning
      group_alive "$pid" || break
      sleep 0.25
    done
  fi
  rm -f "$pidfile"
}

if [[ "$MODE" == stop-gpu || "$MODE" == kill-gpu ]]; then
  [[ $# == 2 ]] || usage
  if [[ "$MODE" == kill-gpu ]]; then stop_gpu "$2" now; else stop_gpu "$2"; fi
  echo "cluster.sh: $MODE $2 done at $(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)"
  exit 0
fi
[[ $# == 1 ]] || usage
case "$MODE" in c1|c2|c3) ;; *) usage ;; esac

command -v "$VLLM_BIN" >/dev/null || die "vLLM executable not found: $VLLM_BIN"
[[ -d "$ADAPTER_DIR" ]] || die "LoRA adapter directory not found: $ADAPTER_DIR (set ADAPTER_DIR)"
LORA_RANK="$(read_lora_rank)"
SEQ_LIMIT=256
[[ "$MODE" != c1 ]] || SEQ_LIMIT=1

start_gpu() {
  local gpu="$1" device="$2" port="$3" pidfile="$PID_DIR/gpu-$1.pid"
  stop_gpu "$gpu"
  echo "Starting vLLM GPU $gpu (CUDA_VISIBLE_DEVICES=$device) on :$port, max-num-seqs=$SEQ_LIMIT, max-model-len=$MAX_MODEL_LEN"
  # setsid: a background job of this script is not a group leader, so setsid execs vLLM directly
  # with pid = its own process group id (the value written to the pid file).
  CUDA_VISIBLE_DEVICES="$device" setsid "$VLLM_BIN" serve "$BASE_MODEL" \
      --host 127.0.0.1 --port "$port" \
      --enable-lora --lora-modules "trained=$ADAPTER_DIR" --max-lora-rank "$LORA_RANK" \
      --max-num-seqs "$SEQ_LIMIT" --gpu-memory-utilization "${GPU_MEMORY_UTILIZATION:-0.90}" \
      --max-model-len "$MAX_MODEL_LEN" $VLLM_EXTRA_ARGS \
      </dev/null >>"$LOG_DIR/vllm-gpu$gpu.log" 2>&1 &
  local pid=$!
  echo "$pid" >"$pidfile"
}

case "$MODE" in
  c1|c2)
    stop_gpu 1
    start_gpu 0 "$GPU0" "$PORT0"
    NGINX_CONFIG="${NGINX_CONFIG:-$NGINX_CONF_DIR/nginx_${MODE}.conf}"
    ;;
  c3)
    start_gpu 0 "$GPU0" "$PORT0"
    start_gpu 1 "$GPU1" "$PORT1"
    NGINX_CONFIG="${NGINX_CONFIG:-$NGINX_CONF_DIR/nginx.gpu.conf}"
    ;;
esac

# Switching configuration = stop the running master, then start with the new file.
# `nginx -s reload -c new.conf` does NOT switch: the master re-reads the file it was started with.
# All three configurations share pid /tmp/shopsnap-nginx.pid and append to the same log files.
NGINX_PID="${NGINX_PID:-/tmp/shopsnap-nginx.pid}"
nginx_switch() {
  local conf="$1" pid
  "$NGINX_BIN" -t -c "$conf"
  if [[ -f "$NGINX_PID" ]] && pid="$(cat "$NGINX_PID")" && alive "$pid"; then
    kill -QUIT "$pid"                       # graceful: finish open requests
    for _ in {1..30}; do alive "$pid" || break; sleep 0.5; done
    if alive "$pid"; then kill -TERM "$pid"; sleep 1; fi
  fi
  # own stdio: a daemonised master that kept ours would hang `cluster.sh c3 | tee …`
  "$NGINX_BIN" -c "$conf" </dev/null >>"$LOG_DIR/nginx-start.log" 2>&1 || die "NGINX did not start: see $LOG_DIR/nginx-start.log"
  echo "cluster.sh: NGINX running $(basename "$conf") (pid $(cat "$NGINX_PID" 2>/dev/null))"
}

if [[ -f "$NGINX_CONFIG" ]]; then
  command -v "$NGINX_BIN" >/dev/null || die "NGINX config exists but executable not found: $NGINX_BIN"
  nginx_switch "$NGINX_CONFIG"
else
  echo "cluster.sh: NGINX config not found: $NGINX_CONFIG; vLLM started, configure/reload NGINX separately" >&2
fi
