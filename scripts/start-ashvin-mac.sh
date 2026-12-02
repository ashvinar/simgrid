#!/usr/bin/env bash
# ==============================================================================
# SimGrid Turnkey Launcher for ashvin-mac (Apple Silicon M5 Pro 64GB, iOS 27.0)
# Powered by simslim 0.15.0 + SimDeck 0.2.1 + cloudflared
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SIMGRID_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

# Defaults
PORT="${PORT:-8787}"
ENABLE_TUNNEL=0
QUALITY="${SIMDECK_QUALITY:-low}"
CODEC="${SIMDECK_CODEC:-auto}"
API_KEY="${SIMGRID_API_KEY:-}"
BOOT_FLEET=0
CHECK_ONLY=0
FLEET_PREFIX="${SIMGRID_PREFIX:-simgrid}"
FLEET_COUNT="${SIMGRID_COUNT:-16}"

# Runtime state
SERVER_PID=""
TUNNEL_PID=""
TUNNEL_LOG=""
SERVER_LOG=""
TUNNEL_URL=""
CLEANING_UP=0

# Colors (disabled if stdout is not a TTY)
if [[ -t 1 ]]; then
  C_RESET=$'\033[0m'
  C_BOLD=$'\033[1m'
  C_DIM=$'\033[2m'
  C_RED=$'\033[0;31m'
  C_GREEN=$'\033[0;32m'
  C_YELLOW=$'\033[0;33m'
  C_CYAN=$'\033[0;36m'
else
  C_RESET="" C_BOLD="" C_DIM="" C_RED="" C_GREEN="" C_YELLOW="" C_CYAN=""
fi

log_info()  { printf "%s[simgrid]%s %s\n" "${C_CYAN}" "${C_RESET}" "$*"; }
log_ok()    { printf "%s[  ok   ]%s %s\n" "${C_GREEN}" "${C_RESET}" "$*"; }
log_warn()  { printf "%s[ warn  ]%s %s\n" "${C_YELLOW}" "${C_RESET}" "$*" >&2; }
log_err()   { printf "%s[ error ]%s %s\n" "${C_RED}" "${C_RESET}" "$*" >&2; }

usage() {
  cat <<EOF
${C_BOLD}SimGrid Turnkey Launcher${C_RESET} — ashvin-mac (m5-pro-64g, iOS 27.0, simslim 0.15.0, simdeck 0.2.1)

Usage:
  $(basename "$0") [options]

Options:
  --port <port>        HTTP/WS port for SimGrid server (default: 8787)
  --tunnel             Expose SimGrid via Cloudflare Quick Tunnel (cloudflared)
  --quality <level>    SimDeck stream quality: low | medium | high (default: low)
  --codec <codec>      SimDeck video codec: auto | h264 | hevc | vp8 | vp9 (default: auto)
  --api-key <key>      Protect API endpoints with SIMGRID_API_KEY (header: X-SimGrid-Key)
  --boot-fleet         Parallel-boot any shutdown ${FLEET_PREFIX}-01..${FLEET_COUNT} simulators
  --check-only         Run preflight checks without starting daemons or server
  -h, --help           Show this help message

Environment Overrides:
  SIMDECK_URL          Use an already-running SimDeck base URL (skips auto-extract)
  SIMDECK_TOKEN        Use a pre-configured SimDeck bearer token
  SIMGRID_API_KEY      API key if --api-key is not provided

Examples:
  $(basename "$0") --check-only
  $(basename "$0") --boot-fleet --port 8787 --quality low --codec auto
  $(basename "$0") --tunnel --api-key "rork-demo-secret"
EOF
}

# Parse CLI flags
while [[ $# -gt 0 ]]; do
  case "$1" in
    --port)
      [[ $# -ge 2 ]] || { log_err "--port requires a value"; exit 2; }
      PORT="$2"
      shift 2
      ;;
    --port=*)
      PORT="${1#*=}"
      shift
      ;;
    --tunnel)
      ENABLE_TUNNEL=1
      shift
      ;;
    --quality)
      [[ $# -ge 2 ]] || { log_err "--quality requires a value"; exit 2; }
      QUALITY="$2"
      shift 2
      ;;
    --quality=*)
      QUALITY="${1#*=}"
      shift
      ;;
    --codec)
      [[ $# -ge 2 ]] || { log_err "--codec requires a value"; exit 2; }
      CODEC="$2"
      shift 2
      ;;
    --codec=*)
      CODEC="${1#*=}"
      shift
      ;;
    --api-key)
      [[ $# -ge 2 ]] || { log_err "--api-key requires a value"; exit 2; }
      API_KEY="$2"
      shift 2
      ;;
    --api-key=*)
      API_KEY="${1#*=}"
      shift
      ;;
    --boot-fleet)
      BOOT_FLEET=1
      shift
      ;;
    --check-only)
      CHECK_ONLY=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      log_err "Unknown option: $1"
      usage
      exit 2
      ;;
  esac
done

# Validate numeric port
if ! [[ "$PORT" =~ ^[0-9]+$ ]] || (( PORT < 1 || PORT > 65535 )); then
  log_err "Invalid port: ${PORT}"
  exit 2
fi

# Graceful cleanup trap
cleanup() {
  if (( CLEANING_UP )); then
    return
  fi
  CLEANING_UP=1
  trap - INT TERM EXIT

  local had_children=0
  if [[ -n "$TUNNEL_PID" || -n "$SERVER_PID" ]]; then
    had_children=1
    printf "\n"
    log_info "Shutting down SimGrid services..."
  fi

  if [[ -n "$TUNNEL_PID" ]] && kill -0 "$TUNNEL_PID" 2>/dev/null; then
    log_info "Stopping cloudflared tunnel (PID ${TUNNEL_PID})..."
    kill -TERM "$TUNNEL_PID" 2>/dev/null || true
    wait "$TUNNEL_PID" 2>/dev/null || true
  fi

  if [[ -n "$SERVER_PID" ]] && kill -0 "$SERVER_PID" 2>/dev/null; then
    log_info "Stopping SimGrid server (PID ${SERVER_PID})..."
    kill -TERM "$SERVER_PID" 2>/dev/null || true
    for _ in 1 2 3 4 5; do
      if ! kill -0 "$SERVER_PID" 2>/dev/null; then
        break
      fi
      sleep 0.3
    done
    if kill -0 "$SERVER_PID" 2>/dev/null; then
      kill -KILL "$SERVER_PID" 2>/dev/null || true
    fi
    wait "$SERVER_PID" 2>/dev/null || true
  fi

  [[ -n "$TUNNEL_LOG" && -f "$TUNNEL_LOG" ]] && rm -f "$TUNNEL_LOG"
  [[ -n "$SERVER_LOG" && -f "$SERVER_LOG" ]] && rm -f "$SERVER_LOG"

  if (( had_children )); then
    log_ok "Shutdown complete (simdeck daemon left running for warm restarts)."
  fi
}

trap cleanup INT TERM EXIT

# ------------------------------------------------------------------------------
# 1. File descriptor limit (critical for 16+ WebRTC streams + WS proxies)
# ------------------------------------------------------------------------------
raise_ulimit() {
  local target=65536
  local current
  current="$(ulimit -n 2>/dev/null || echo 256)"
  if [[ "$current" != "unlimited" ]] && [[ "$current" =~ ^[0-9]+$ ]] && (( current < target )); then
    if ulimit -n "$target" 2>/dev/null; then
      log_ok "Raised open file descriptor limit: ${current} -> $(ulimit -n)"
    elif ulimit -n 16384 2>/dev/null; then
      log_warn "Could not set ulimit -n ${target}; raised to $(ulimit -n)"
    else
      log_warn "Unable to raise ulimit -n (current: ${current}); high-density WebRTC may need launchctl limit maxfiles"
    fi
  else
    log_ok "Open file descriptor limit: ${current}"
  fi
}

# ------------------------------------------------------------------------------
# 2. Preflight checks
# ------------------------------------------------------------------------------
preflight_checks() {
  local failures=0
  printf "\n%s=== SimGrid Preflight (ashvin-mac / Apple Silicon) ===%s\n" "${C_BOLD}" "${C_RESET}"

  raise_ulimit

  # Host telemetry (macOS)
  if [[ "$(uname -s)" == "Darwin" ]]; then
    local chip ram_bytes ram_gb
    chip="$(sysctl -n machdep.cpu.brand_string 2>/dev/null || echo "Apple Silicon")"
    ram_bytes="$(sysctl -n hw.memsize 2>/dev/null || echo 0)"
    ram_gb="$(( ram_bytes / 1073741824 ))"
    log_info "Host: $(hostname -s 2>/dev/null || hostname) | ${chip} | ${ram_gb} GB RAM"
  else
    log_warn "Non-macOS host detected ($(uname -s)); xcrun simctl and simdeck require macOS."
  fi

  # Node.js
  if command -v node >/dev/null 2>&1; then
    local node_ver
    node_ver="$(node -v)"
    log_ok "node: ${node_ver} ($(command -v node))"
  else
    log_err "node not found in PATH (Node.js 20+ required)"
    failures=$((failures + 1))
  fi

  # jq
  if command -v jq >/dev/null 2>&1; then
    log_ok "jq: $(jq --version 2>/dev/null || echo installed)"
  else
    log_warn "jq not found (falling back to regex/node parsing; recommend: brew install jq)"
  fi

  # xcrun simctl
  if command -v xcrun >/dev/null 2>&1 && xcrun simctl help >/dev/null 2>&1; then
    log_ok "xcrun simctl: available"
  else
    log_err "xcrun simctl not available (install Xcode & Command Line Tools)"
    failures=$((failures + 1))
  fi

  # simdeck
  if command -v simdeck >/dev/null 2>&1; then
    local simdeck_ver
    simdeck_ver="$(simdeck --version 2>/dev/null | head -n 1 || echo "installed")"
    log_ok "simdeck: ${simdeck_ver} ($(command -v simdeck))"
  else
    if [[ -n "${SIMDECK_URL:-}" && -n "${SIMDECK_TOKEN:-}" ]]; then
      log_warn "simdeck CLI not in PATH, but SIMDECK_URL & SIMDECK_TOKEN are pre-set"
    else
      log_err "simdeck not found in PATH (expected simdeck 0.2.1)"
      failures=$((failures + 1))
    fi
  fi

  # simslim (informational)
  if command -v simslim >/dev/null 2>&1; then
    local simslim_ver
    simslim_ver="$(simslim --version 2>/dev/null | head -n 1 || echo "installed")"
    log_ok "simslim: ${simslim_ver}"
  else
    log_warn "simslim not found in PATH (golden simulators should still be pre-slimmed)"
  fi

  # cloudflared (required only when --tunnel is passed)
  if command -v cloudflared >/dev/null 2>&1; then
    local cf_ver
    cf_ver="$(cloudflared --version 2>/dev/null | head -n 1 || echo "installed")"
    log_ok "cloudflared: ${cf_ver}"
  else
    if (( ENABLE_TUNNEL )); then
      log_err "cloudflared not found in PATH but --tunnel was requested (install: brew install cloudflared)"
      failures=$((failures + 1))
    else
      log_info "cloudflared: not installed (optional; needed only for --tunnel)"
    fi
  fi

  # Fleet inventory summary (if xcrun simctl works)
  if command -v xcrun >/dev/null 2>&1 && xcrun simctl help >/dev/null 2>&1; then
    local sim_json booted_cnt shutdown_cnt total_cnt all_booted_cnt
    sim_json="$(xcrun simctl list devices -j 2>/dev/null || echo '{}')"
    if command -v jq >/dev/null 2>&1; then
      total_cnt="$(printf '%s' "$sim_json" | jq --arg p "${FLEET_PREFIX}-" '[.devices[][] | select(.name | startswith($p))] | length' 2>/dev/null || echo 0)"
      booted_cnt="$(printf '%s' "$sim_json" | jq --arg p "${FLEET_PREFIX}-" '[.devices[][] | select((.name | startswith($p)) and .state == "Booted")] | length' 2>/dev/null || echo 0)"
      all_booted_cnt="$(printf '%s' "$sim_json" | jq '[.devices[][] | select(.state == "Booted")] | length' 2>/dev/null || echo 0)"
      shutdown_cnt="$(( total_cnt - booted_cnt ))"
      log_info "Fleet (${FLEET_PREFIX}-*): ${booted_cnt} booted, ${shutdown_cnt} shutdown (${total_cnt} total) | All booted simulators: ${all_booted_cnt}"
    elif command -v node >/dev/null 2>&1; then
      local counts
      counts="$(printf '%s' "$sim_json" | node -e '
        const data = JSON.parse(require("fs").readFileSync(0, "utf8") || "{}");
        const prefix = process.argv[1];
        const flat = Object.values(data.devices || {}).flat();
        const all = flat.filter(d => (d.name || "").startsWith(prefix));
        const booted = all.filter(d => d.state === "Booted").length;
        const allBooted = flat.filter(d => d.state === "Booted").length;
        console.log(`${booted} ${all.length - booted} ${all.length} ${allBooted}`);
      ' "${FLEET_PREFIX}-" 2>/dev/null || echo "0 0 0 0")"
      read -r booted_cnt shutdown_cnt total_cnt all_booted_cnt <<< "$counts"
      log_info "Fleet (${FLEET_PREFIX}-*): ${booted_cnt} booted, ${shutdown_cnt} shutdown (${total_cnt} total) | All booted simulators: ${all_booted_cnt}"
    fi
  fi

  # Check SimDeck daemon status during check-only
  if (( CHECK_ONLY )) && command -v simdeck >/dev/null 2>&1; then
    if simdeck service status >/dev/null 2>&1; then
      log_ok "simdeck service: running"
    else
      log_warn "simdeck service: not currently running (will auto-start when launched without --check-only)"
    fi
  fi

  if (( failures > 0 )); then
    log_err "Preflight failed with ${failures} error(s)."
    return 1
  fi

  log_ok "All preflight checks passed."
  return 0
}

# ------------------------------------------------------------------------------
# 3. Optional parallel fleet boot (--boot-fleet)
# ------------------------------------------------------------------------------
boot_fleet_parallel() {
  log_info "Scanning for shutdown ${FLEET_PREFIX}-01..$(printf '%02d' "$FLEET_COUNT") simulators..."
  local sim_json to_boot_list
  sim_json="$(xcrun simctl list devices -j)"

  if command -v jq >/dev/null 2>&1; then
    to_boot_list="$(printf '%s' "$sim_json" | jq -r --arg p "${FLEET_PREFIX}-" '
      .devices[][]
      | select((.name | test("^" + $p + "[0-9]+$")) and (.state != "Booted") and (.isAvailable != false))
      | "\(.udid)\t\(.name)"
    ')"
  else
    to_boot_list="$(printf '%s' "$sim_json" | node -e '
      const data = JSON.parse(require("fs").readFileSync(0, "utf8") || "{}");
      const re = new RegExp("^" + process.argv[1] + "[0-9]+$");
      for (const d of Object.values(data.devices || {}).flat()) {
        if (re.test(d.name || "") && d.state !== "Booted" && d.isAvailable !== false) {
          console.log(`${d.udid}\t${d.name}`);
        }
      }
    ' "${FLEET_PREFIX}-")"
  fi

  if [[ -z "$to_boot_list" ]]; then
    log_ok "All ${FLEET_PREFIX}-* simulators are already booted."
    return 0
  fi

  local pids=()
  local count=0
  local start_ns
  start_ns="$(node -e 'console.log(Date.now())' 2>/dev/null || date +%s000)"

  while IFS=$'\t' read -r udid name; do
    [[ -z "$udid" ]] && continue
    count=$((count + 1))
    log_info "Booting ${name} (${udid})..."
    xcrun simctl boot "$udid" >/dev/null 2>&1 &
    pids+=("$!")
  done <<< "$to_boot_list"

  local boot_failures=0
  for pid in "${pids[@]}"; do
    if ! wait "$pid"; then
      boot_failures=$((boot_failures + 1))
    fi
  done

  local end_ns elapsed_s
  end_ns="$(node -e 'console.log(Date.now())' 2>/dev/null || date +%s000)"
  elapsed_s="$(awk -v s="$start_ns" -v e="$end_ns" 'BEGIN { printf "%.2f", (e - s) / 1000.0 }')"

  if (( boot_failures > 0 )); then
    log_warn "Parallel boot finished in ${elapsed_s}s (${count} targeted, ${boot_failures} returned non-zero — may already be booting)."
  else
    log_ok "Parallel-booted ${count} simulator(s) in ${elapsed_s}s."
  fi
}

# ------------------------------------------------------------------------------
# 4. Extract SIMDECK_URL and SIMDECK_TOKEN from `simdeck service status`
# ------------------------------------------------------------------------------
extract_simdeck_credentials() {
  local raw="$1"
  local url="" token=""

  # Attempt 1: JSON parsing via jq
  if command -v jq >/dev/null 2>&1 && printf '%s' "$raw" | jq -e . >/dev/null 2>&1; then
    url="$(printf '%s' "$raw" | jq -r '.url // .baseUrl // .base_url // .endpoint // .serverUrl // empty' 2>/dev/null || true)"
    if [[ -z "$url" ]]; then
      local host port
      host="$(printf '%s' "$raw" | jq -r '.host // "127.0.0.1"' 2>/dev/null || echo "127.0.0.1")"
      port="$(printf '%s' "$raw" | jq -r '.port // empty' 2>/dev/null || true)"
      if [[ -n "$port" ]]; then
        url="http://${host}:${port}"
      fi
    fi
    token="$(printf '%s' "$raw" | jq -r '.token // .authToken // .auth_token // .bearerToken // .apiToken // empty' 2>/dev/null || true)"
  fi

  # Attempt 2: Regex extraction from text output (handles key: value, URL lines, Bearer tokens)
  if [[ -z "$url" ]]; then
    url="$(printf '%s\n' "$raw" | grep -Eo 'https?://[A-Za-z0-9._-]+:[0-9]+' | head -n 1 || true)"
  fi
  if [[ -z "$url" ]]; then
    local parsed_port
    parsed_port="$(printf '%s\n' "$raw" | sed -nE 's/.*[Pp]ort[^0-9]*([0-9]{2,5}).*/\1/p' | head -n 1 || true)"
    if [[ -n "$parsed_port" ]]; then
      url="http://127.0.0.1:${parsed_port}"
    fi
  fi

  if [[ -z "$token" ]]; then
    token="$(printf '%s\n' "$raw" | sed -nE 's/.*[Tt]oken[[:space:]]*[:=][[:space:]]*["'\'']?([A-Za-z0-9._~+/-]{8,})["'\'']?.*/\1/p' | head -n 1 || true)"
  fi
  if [[ -z "$token" ]]; then
    token="$(printf '%s\n' "$raw" | sed -nE 's/.*Authorization:[[:space:]]*Bearer[[:space:]]+([A-Za-z0-9._~+/-]{8,}).*/\1/p' | head -n 1 || true)"
  fi

  # Export only if not already set in env
  if [[ -z "${SIMDECK_URL:-}" && -n "$url" ]]; then
    SIMDECK_URL="${url%/}"
  fi
  if [[ -z "${SIMDECK_TOKEN:-}" && -n "$token" ]]; then
    SIMDECK_TOKEN="$token"
  fi
}

ensure_simdeck_daemon() {
  if [[ -n "${SIMDECK_URL:-}" && -n "${SIMDECK_TOKEN:-}" ]]; then
    log_ok "Using pre-configured SIMDECK_URL=${SIMDECK_URL} (SIMDECK_TOKEN set)"
    export SIMDECK_URL SIMDECK_TOKEN
    return 0
  fi

  local status_out=""
  local is_running=0

  # Prefer JSON output if supported, fall back to plain status
  if status_out="$(simdeck service status --json 2>/dev/null)" && [[ -n "$status_out" ]]; then
    if ! printf '%s' "$status_out" | grep -Eqi 'stopped|not running|inactive|false'; then
      is_running=1
    fi
  elif status_out="$(simdeck service status 2>&1)"; then
    if ! printf '%s' "$status_out" | grep -Eqi 'not running|stopped|inactive'; then
      is_running=1
    fi
  fi

  if (( ! is_running )); then
    log_info "Starting simdeck daemon (--video-codec ${CODEC} --stream-quality ${QUALITY})..."
    simdeck service start --video-codec "$CODEC" --stream-quality "$QUALITY"

    # Wait up to 15s for simdeck service status to report healthy
    local attempt
    for attempt in $(seq 1 30); do
      if status_out="$(simdeck service status --json 2>/dev/null)" && [[ -n "$status_out" ]]; then
        extract_simdeck_credentials "$status_out"
        if [[ -n "${SIMDECK_URL:-}" ]]; then
          break
        fi
      elif status_out="$(simdeck service status 2>&1)"; then
        extract_simdeck_credentials "$status_out"
        if [[ -n "${SIMDECK_URL:-}" ]]; then
          break
        fi
      fi
      sleep 0.5
    done
  else
    log_ok "simdeck daemon is already running."
    extract_simdeck_credentials "$status_out"
    # A running daemon keeps the flags it was started with; say so instead of reporting ours.
    local running_codec running_quality
    running_codec="$(printf '%s' "$status_out" | sed -nE 's/.*"videoCodec"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' | head -1)"
    running_quality="$(printf '%s' "$status_out" | sed -nE 's/.*"streamQualityProfile"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' | head -1)"
    if [[ -n "$running_codec" && "$running_codec" != "$CODEC" ]] || [[ -n "$running_quality" && "$running_quality" != "$QUALITY" ]]; then
      log_warn "Running simdeck daemon defaults are codec=${running_codec:-?} quality=${running_quality:-?}, not the requested ${CODEC}/${QUALITY}."
      log_warn "SimGrid streams still request codec=${CODEC} per stream; to change the daemon defaults run: simdeck service restart --video-codec ${CODEC} --stream-quality ${QUALITY}"
    fi
    # If JSON didn't include token/url, also inspect plain text output
    if [[ -z "${SIMDECK_URL:-}" || -z "${SIMDECK_TOKEN:-}" ]]; then
      local plain_out
      plain_out="$(simdeck service status 2>&1 || true)"
      extract_simdeck_credentials "$plain_out"
    fi
  fi

  if [[ -z "${SIMDECK_URL:-}" ]]; then
    log_err "Could not extract SIMDECK_URL from 'simdeck service status'."
    log_err "Raw output was:"
    printf '%s\n' "$status_out" >&2
    log_err "You can pass SIMDECK_URL and SIMDECK_TOKEN explicitly via environment variables."
    exit 1
  fi

  if [[ -z "${SIMDECK_TOKEN:-}" ]]; then
    log_warn "SIMDECK_TOKEN was not found in 'simdeck service status'; continuing (SimDeck may be running without auth or using env)."
    SIMDECK_TOKEN=""
  fi

  export SIMDECK_URL SIMDECK_TOKEN
  log_ok "SimDeck ready at ${SIMDECK_URL} (token: ${SIMDECK_TOKEN:+configured}${SIMDECK_TOKEN:-none})"
}

# ------------------------------------------------------------------------------
# 5. Ensure Node dependencies
# ------------------------------------------------------------------------------
ensure_dependencies() {
  if [[ ! -d "${SIMGRID_DIR}/node_modules/ws" || ! -d "${SIMGRID_DIR}/node_modules/werift" ]]; then
    log_info "Installing/updating dependencies (ws, werift)..."
    (cd "$SIMGRID_DIR" && npm install --omit=dev)
    log_ok "Dependencies installed."
  else
    log_ok "Dependencies present (${SIMGRID_DIR}/node_modules)."
  fi
}

# ------------------------------------------------------------------------------
# 6. Launch SimGrid server & wait for /api/v1/health
# ------------------------------------------------------------------------------
# Turn off the log subsystem that floods a driven fleet (see scripts/quiet-sim-logs.sh).
quiet_simulator_logs() {
  local out
  if out="$("${SCRIPT_DIR}/quiet-sim-logs.sh" --prefix "$FLEET_PREFIX" 2>&1)"; then
    log_ok "$out"
  else
    log_warn "Could not quiet simulator logs (streams will stall more under load): ${out}"
  fi
}

start_simgrid_server() {
  SERVER_LOG="$(mktemp -t simgrid-server.XXXXXX.log)"
  log_info "Starting SimGrid server in live mode on http://127.0.0.1:${PORT}..."

  (
    cd "$SIMGRID_DIR"
    export SIMGRID_MODE="live"
    export PORT="$PORT"
    export SIMDECK_URL="$SIMDECK_URL"
    export SIMDECK_TOKEN="${SIMDECK_TOKEN:-}"
    export SIMGRID_VIDEO_CODEC="$CODEC"
    if [[ -n "$API_KEY" ]]; then
      export SIMGRID_API_KEY="$API_KEY"
    fi
    exec node server/index.mjs
  ) >"$SERVER_LOG" 2>&1 &
  SERVER_PID="$!"

  local health_url="http://127.0.0.1:${PORT}/api/v1/health"
  local ready=0
  local i
  for i in $(seq 1 40); do
    if ! kill -0 "$SERVER_PID" 2>/dev/null; then
      log_err "SimGrid server exited unexpectedly during startup. Logs:"
      cat "$SERVER_LOG" >&2
      exit 1
    fi
    if curl -fsS --max-time 2 "$health_url" >/dev/null 2>&1; then
      ready=1
      break
    fi
    sleep 0.5
  done

  if (( ! ready )); then
    log_err "Timed out waiting for ${health_url}. Server logs:"
    cat "$SERVER_LOG" >&2
    exit 1
  fi

  log_ok "SimGrid server healthy (PID ${SERVER_PID}) -> ${health_url}"
}

# ------------------------------------------------------------------------------
# 7. Optional Public Tunnel (--tunnel: cloudflared with localhost.run fallback)
# ------------------------------------------------------------------------------
start_localhost_run_fallback() {
  if ! command -v ssh >/dev/null 2>&1; then
    return 1
  fi
  TUNNEL_LOG="$(mktemp -t simgrid-lhr.XXXXXX.log)"
  log_info "Falling back to localhost.run SSH HTTPS tunnel -> http://127.0.0.1:${PORT}..."

  ssh -o StrictHostKeyChecking=no \
      -o UserKnownHostsFile=/dev/null \
      -o ServerAliveInterval=30 \
      -o ExitOnForwardFailure=yes \
      -o BatchMode=yes \
      -N -R "80:127.0.0.1:${PORT}" nokey@localhost.run >"$TUNNEL_LOG" 2>&1 &
  TUNNEL_PID="$!"

  local i
  for i in $(seq 1 30); do
    if ! kill -0 "$TUNNEL_PID" 2>/dev/null; then
      TUNNEL_PID=""
      return 1
    fi
    TUNNEL_URL="$(grep -Eo 'https://[A-Za-z0-9-]+\.lhr\.life' "$TUNNEL_LOG" | head -n 1 || true)"
    if [[ -n "$TUNNEL_URL" ]]; then
      log_ok "localhost.run HTTPS Tunnel live: ${TUNNEL_URL}"
      return 0
    fi
    sleep 0.5
  done

  return 1
}

start_cloudflare_tunnel() {
  TUNNEL_LOG="$(mktemp -t simgrid-tunnel.XXXXXX.log)"
  log_info "Launching cloudflared tunnel -> http://127.0.0.1:${PORT}..."

  cloudflared tunnel --url "http://127.0.0.1:${PORT}" --no-autoupdate >"$TUNNEL_LOG" 2>&1 &
  TUNNEL_PID="$!"

  local cf_failed=0
  local i
  for i in $(seq 1 40); do
    if ! kill -0 "$TUNNEL_PID" 2>/dev/null; then
      cf_failed=1
      TUNNEL_PID=""
      break
    fi
    TUNNEL_URL="$(grep -Eo 'https://[A-Za-z0-9-]+\.trycloudflare\.com' "$TUNNEL_LOG" | head -n 1 || true)"
    if [[ -n "$TUNNEL_URL" ]]; then
      break
    fi
    sleep 0.5
  done

  if [[ -n "$TUNNEL_URL" ]]; then
    log_ok "Cloudflare Quick Tunnel live: ${TUNNEL_URL}"
    return 0
  fi

  if (( cf_failed )); then
    log_warn "cloudflared quick tunnel failed (often HTTP 429 rate-limit on datacenter IPs):"
    tail -n 5 "$TUNNEL_LOG" >&2 || true
  else
    log_warn "cloudflared did not return a URL within 20s; switching to fallback..."
    kill "$TUNNEL_PID" 2>/dev/null || true
    TUNNEL_PID=""
  fi

  if start_localhost_run_fallback; then
    return 0
  fi

  log_warn "Could not open an automatic public tunnel. SimGrid is STILL running locally at http://127.0.0.1:${PORT}."
  log_warn "You can access it via 'mthr bm desktop ashvin-mac' (open http://127.0.0.1:${PORT} in Safari) or an authenticated named cloudflared tunnel."
}

# ------------------------------------------------------------------------------
# 8. Summary banner + copy-pasteable curl commands
# ------------------------------------------------------------------------------
print_summary_banner() {
  local base_url="http://127.0.0.1:${PORT}"
  local public_base="${TUNNEL_URL:-$base_url}"
  local auth_header=""
  if [[ -n "$API_KEY" ]]; then
    auth_header=" -H \"X-SimGrid-Key: ${API_KEY}\""
  fi

  local health_json pool_summary="n/a"
  health_json="$(curl -fsS --max-time 3 "${base_url}/api/v1/health" 2>/dev/null || echo '{}')"
  if command -v jq >/dev/null 2>&1; then
    pool_summary="$(curl -fsS --max-time 3 ${API_KEY:+-H "X-SimGrid-Key: ${API_KEY}"} "${base_url}/api/v1/pool" 2>/dev/null \
      | jq -r '
        "booted=\(.summary.booted // (.simulators | length) // "?")"
        + " idle=\(.summary.idle // "?")"
        + (if (.host.simulatorRamGb // .host.simFootprintGb) then " simRAM=\(.host.simulatorRamGb // .host.simFootprintGb)GB" else " hostRAMused=\(.host.ramUsedGb // "?")GB" end)
        + "/\(.host.ramTotalGb // .host.hostRamGb // 64)GB"
        + " cost=$\(.economics.costPerSimHourUsd // 0.0625)/sim-hr"
      ' 2>/dev/null || echo "ready")"
  fi

  cat <<EOF

${C_BOLD}${C_GREEN}==============================================================================
  SimGrid LIVE on ashvin-mac
==============================================================================${C_RESET}
  Local Dashboard : ${C_CYAN}${base_url}${C_RESET}
  SimDeck Daemon  : ${SIMDECK_URL} (codec=${CODEC}, quality=${QUALITY})
  Fleet Snapshot  : ${pool_summary}
  API Key Auth    : ${API_KEY:+ENABLED (X-SimGrid-Key required)}${API_KEY:-disabled (open local mode)}
EOF

  if [[ -n "$TUNNEL_URL" ]]; then
    cat <<EOF
  ${C_BOLD}Public Tunnel   : ${C_GREEN}${TUNNEL_URL}${C_RESET}
EOF
  fi

  cat <<EOF

${C_BOLD}Quick Test Commands:${C_RESET}
  # 1. Health & Pool status
  curl -s ${public_base}/api/v1/health | jq .
  curl -s${auth_header} ${public_base}/api/v1/pool | jq .

  # 2. Acquire a simulator session (Rork / Vibecode / AI Agent)
  curl -s -X POST${auth_header} -H "Content-Type: application/json" \\
    -d '{"owner":"rork-demo"}' \\
    ${public_base}/api/v1/sessions | jq .

  # 3. Run full end-to-end smoke test
  SIMGRID_URL=${public_base}${API_KEY:+ SIMGRID_API_KEY=${API_KEY}} npm run smoke

${C_DIM}Press Ctrl-C to stop SimGrid server${TUNNEL_PID:+ and cloudflared tunnel} cleanly.${C_RESET}
EOF
}

# ==============================================================================
# Main
# ==============================================================================
main() {
  preflight_checks

  if (( CHECK_ONLY )); then
    log_info "--check-only specified; exiting without starting daemons."
    exit 0
  fi

  if (( BOOT_FLEET )); then
    boot_fleet_parallel
  fi

  ensure_simdeck_daemon
  ensure_dependencies
  quiet_simulator_logs
  start_simgrid_server

  if (( ENABLE_TUNNEL )); then
    start_cloudflare_tunnel
  fi

  print_summary_banner

  # Stream server logs to foreground and exit if server process terminates
  tail -n +1 -f "$SERVER_LOG" &
  local tail_pid="$!"
  set +e
  wait "$SERVER_PID"
  local server_rc=$?
  set -e
  kill "$tail_pid" 2>/dev/null || true
  if (( server_rc != 0 && ! CLEANING_UP )); then
    log_err "SimGrid server exited with code ${server_rc}."
  fi
  exit "$server_rc"
}

main "$@"
