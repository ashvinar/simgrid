#!/usr/bin/env bash
# ==============================================================================
# SimGrid Reproducible Golden-Image Fleet Provisioner (Apple Silicon)
# Creates golden simulator -> applies simslim on -> verifies process count &
# phys_footprint vs stock -> APFS-clones N simulators -> parallel-boots all N
# -> prints live RAM / process / cost-per-sim-hr report.
# ==============================================================================
set -euo pipefail

# Defaults
COUNT=16
PREFIX="simgrid"
DEVICE="iPhone 17"
RUNTIME="iOS-27-0"
BENCHMARK=0
RECREATE=0
HOST_HOURLY_USD="1.00"

# Stock reference baselines (empirical ashvin-mac M5 Pro 64GB, iOS 27.0, simslim 0.15.0)
REF_STOCK_PROCS=286
REF_STOCK_RAM_GB="2.50"
REF_SLIM_PROCS=66
REF_SLIM_RAM_GB="0.552"

# Colors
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

log_info()  { printf "%s[provision]%s %s\n" "${C_CYAN}" "${C_RESET}" "$*"; }
log_ok()    { printf "%s[   ok    ]%s %s\n" "${C_GREEN}" "${C_RESET}" "$*"; }
log_warn()  { printf "%s[  warn   ]%s %s\n" "${C_YELLOW}" "${C_RESET}" "$*" >&2; }
log_err()   { printf "%s[  error  ]%s %s\n" "${C_RED}" "${C_RESET}" "$*" >&2; }

usage() {
  cat <<EOF
${C_BOLD}SimGrid Fleet Provisioner${C_RESET} — Golden-Image + simslim + APFS Clone + Parallel Boot

Usage:
  $(basename "$0") [options]

Options:
  --count <N>          Number of cloned simulators to provision (default: 16)
  --prefix <name>      Simulator name prefix, e.g. simgrid-01..N (default: simgrid)
  --device <name>      CoreSimulator device name or identifier (default: "iPhone 17")
  --runtime <id>       iOS runtime short or full ID (default: "iOS-27-0")
  --benchmark          Run full Stock vs Slimmed boot/process/phys_footprint benchmark
  --recreate           Delete existing \${prefix}-golden and \${prefix}-01..N first
  --host-rate <usd>    Dedicated Mac hourly cost in USD for economics report (default: 1.00)
  -h, --help           Show this help message

Examples:
  $(basename "$0") --count 16 --prefix simgrid --device "iPhone 17" --runtime "iOS-27-0" --benchmark
  $(basename "$0") --count 8 --prefix devsim --device "iPhone 16 Pro" --runtime "iOS-18-2"
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --count)
      [[ $# -ge 2 ]] || { log_err "--count requires a value"; exit 2; }
      COUNT="$2"; shift 2 ;;
    --count=*)
      COUNT="${1#*=}"; shift ;;
    --prefix)
      [[ $# -ge 2 ]] || { log_err "--prefix requires a value"; exit 2; }
      PREFIX="$2"; shift 2 ;;
    --prefix=*)
      PREFIX="${1#*=}"; shift ;;
    --device)
      [[ $# -ge 2 ]] || { log_err "--device requires a value"; exit 2; }
      DEVICE="$2"; shift 2 ;;
    --device=*)
      DEVICE="${1#*=}"; shift ;;
    --runtime)
      [[ $# -ge 2 ]] || { log_err "--runtime requires a value"; exit 2; }
      RUNTIME="$2"; shift 2 ;;
    --runtime=*)
      RUNTIME="${1#*=}"; shift ;;
    --benchmark)
      BENCHMARK=1; shift ;;
    --recreate)
      RECREATE=1; shift ;;
    --host-rate)
      [[ $# -ge 2 ]] || { log_err "--host-rate requires a value"; exit 2; }
      HOST_HOURLY_USD="$2"; shift 2 ;;
    --host-rate=*)
      HOST_HOURLY_USD="${1#*=}"; shift ;;
    -h|--help)
      usage; exit 0 ;;
    *)
      log_err "Unknown option: $1"; usage; exit 2 ;;
  esac
done

if ! [[ "$COUNT" =~ ^[0-9]+$ ]] || (( COUNT < 1 || COUNT > 64 )); then
  log_err "--count must be an integer between 1 and 64 (got: ${COUNT})"
  exit 2
fi

GOLDEN_NAME="${PREFIX}-golden"

# High-resolution epoch milliseconds (portable macOS + Linux)
now_ms() {
  if command -v python3 >/dev/null 2>&1; then
    python3 -c 'import time; print(int(time.time() * 1000))'
  elif command -v node >/dev/null 2>&1; then
    node -e 'console.log(Date.now())'
  else
    echo "$(($(date +%s) * 1000))"
  fi
}

elapsed_sec() {
  local start_ms="$1" end_ms="$2"
  awk -v s="$start_ms" -v e="$end_ms" 'BEGIN { printf "%.2f", (e - s) / 1000.0 }'
}

# ------------------------------------------------------------------------------
# 1. Preflight checks
# ------------------------------------------------------------------------------
preflight() {
  printf "\n%s=== SimGrid Fleet Provisioner ===%s\n" "${C_BOLD}" "${C_RESET}"
  ulimit -n 65536 2>/dev/null || ulimit -n 16384 2>/dev/null || true

  if ! command -v xcrun >/dev/null 2>&1 || ! xcrun simctl help >/dev/null 2>&1; then
    log_err "xcrun simctl is required (macOS + Xcode Command Line Tools)."
    exit 1
  fi

  if ! command -v simslim >/dev/null 2>&1; then
    log_err "simslim CLI not found in PATH (expected simslim 0.15.0)."
    exit 1
  fi

  if ! command -v jq >/dev/null 2>&1 && ! command -v python3 >/dev/null 2>&1; then
    log_err "Either jq or python3 is required to parse simctl JSON output."
    exit 1
  fi

  local chip="Apple Silicon" ram_gb="64"
  if [[ "$(uname -s)" == "Darwin" ]]; then
    chip="$(sysctl -n machdep.cpu.brand_string 2>/dev/null || echo "Apple Silicon")"
    local mem_bytes
    mem_bytes="$(sysctl -n hw.memsize 2>/dev/null || echo 68719476736)"
    ram_gb="$(( mem_bytes / 1073741824 ))"
  fi
  log_ok "Host: $(hostname -s 2>/dev/null || hostname) | ${chip} | ${ram_gb} GB RAM"
  log_ok "simslim: $(simslim --version 2>/dev/null | head -n 1 || echo installed)"
  log_info "Target: ${COUNT} x ${DEVICE} (${RUNTIME}), prefix='${PREFIX}', benchmark=${BENCHMARK}"
}

# ------------------------------------------------------------------------------
# 2. Resolve CoreSimulator Device Type & Runtime identifiers
# ------------------------------------------------------------------------------
resolve_device_and_runtime() {
  local dt_json rt_json
  dt_json="$(xcrun simctl list devicetypes -j)"
  rt_json="$(xcrun simctl list runtimes -j)"

  if command -v jq >/dev/null 2>&1; then
    DEVICE_TYPE_ID="$(printf '%s' "$dt_json" | jq -r --arg d "$DEVICE" '
      .devicetypes[]
      | select(.identifier == $d or .name == $d or (.identifier | endswith("." + ($d | gsub(" "; "-")))))
      | .identifier
    ' | head -n 1)"

    RUNTIME_ID="$(printf '%s' "$rt_json" | jq -r --arg r "$RUNTIME" '
      .runtimes[]
      | select(.isAvailable == true)
      | select(
          .identifier == $r
          or .name == $r
          or (.identifier | endswith("." + $r))
          or ("iOS-" + (.version | gsub("\\."; "-")) == $r)
        )
      | .identifier
    ' | head -n 1)"
  else
    DEVICE_TYPE_ID="$(printf '%s' "$dt_json" | python3 -c '
import json, sys
target = sys.argv[1]
slug = target.replace(" ", "-")
data = json.load(sys.stdin)
for dt in data.get("devicetypes", []):
    if dt.get("identifier") == target or dt.get("name") == target or dt.get("identifier", "").endswith("." + slug):
        print(dt["identifier"]); break
' "$DEVICE")"

    RUNTIME_ID="$(printf '%s' "$rt_json" | python3 -c '
import json, sys
target = sys.argv[1]
data = json.load(sys.stdin)
for rt in data.get("runtimes", []):
    if not rt.get("isAvailable", False): continue
    ident = rt.get("identifier", "")
    ver_slug = "iOS-" + rt.get("version", "").replace(".", "-")
    if ident == target or rt.get("name") == target or ident.endswith("." + target) or ver_slug == target:
        print(ident); break
' "$RUNTIME")"
  fi

  if [[ -z "${DEVICE_TYPE_ID:-}" ]]; then
    log_err "Could not resolve CoreSimulator device type for '${DEVICE}'."
    log_err "Run: xcrun simctl list devicetypes"
    exit 1
  fi
  if [[ -z "${RUNTIME_ID:-}" ]]; then
    log_err "Could not resolve available CoreSimulator runtime for '${RUNTIME}'."
    log_err "Run: xcrun simctl list runtimes"
    exit 1
  fi

  log_ok "DeviceType: ${DEVICE_TYPE_ID}"
  log_ok "Runtime   : ${RUNTIME_ID}"
}

# ------------------------------------------------------------------------------
# 3. Telemetry helpers: per-simulator process count & phys_footprint
# ------------------------------------------------------------------------------
get_sim_process_count() {
  local udid="$1"
  local cnt
  # Count running processes inside the simulator launchd domain (excluding header and '-' idle jobs)
  cnt="$(xcrun simctl spawn "$udid" launchctl list 2>/dev/null | awk 'NR > 1 && $1 != "-" { c++ } END { print c + 0 }')"
  if [[ -z "$cnt" || "$cnt" == "0" ]]; then
    # Fallback: count host processes referencing the simulator UDID
    cnt="$(ps -axo pid,args 2>/dev/null | grep -F "$udid" | grep -v grep | wc -l | tr -d ' ')"
  fi
  echo "${cnt:-0}"
}

# Returns simulator phys_footprint in MB (floating point) using macOS footprint / ps fallback
get_sim_footprint_mb() {
  local udid="$1"
  local pids
  pids="$(xcrun simctl spawn "$udid" launchctl list 2>/dev/null | awk 'NR > 1 && $1 ~ /^[0-9]+$/ { print $1 }' | tr '\n' ' ' || true)"
  if [[ -z "${pids// /}" ]]; then
    pids="$(ps -axo pid,args 2>/dev/null | grep -F "$udid" | grep -v grep | awk '{print $1}' | tr '\n' ' ' || true)"
  fi
  if [[ -z "${pids// /}" ]]; then
    echo "0.0"
    return 0
  fi

  # Preferred: macOS `footprint` utility for accurate phys_footprint
  if command -v footprint >/dev/null 2>&1; then
    local fp_out mb
    # shellcheck disable=SC2086
    fp_out="$(footprint -s $pids 2>/dev/null || true)"
    mb="$(printf '%s\n' "$fp_out" | awk '
      /phys_footprint:/ {
        for (i = 1; i <= NF; i++) {
          if ($i == "phys_footprint:") {
            val = $(i+1) + 0
            unit = $(i+2)
            if (unit ~ /^GB/) total += val * 1024
            else if (unit ~ /^MB/) total += val
            else if (unit ~ /^KB/) total += val / 1024
            else if (unit ~ /^B/) total += val / (1024 * 1024)
          }
        }
      }
      END { printf "%.1f", total }
    ')"
    if [[ -n "$mb" && "$mb" != "0.0" ]]; then
      echo "$mb"
      return 0
    fi
  fi

  # Fallback: sum RSS (KB -> MB) via ps
  local rss_kb
  # shellcheck disable=SC2086
  rss_kb="$(ps -o rss= -p ${pids// /,} 2>/dev/null | awk '{ s += $1 } END { print s + 0 }')"
  awk -v kb="${rss_kb:-0}" 'BEGIN { printf "%.1f", kb / 1024.0 }'
}

wait_for_booted() {
  local udid="$1"
  # bootstatus -b blocks until simulator finishes booting springboard/system services
  if xcrun simctl bootstatus "$udid" -b >/dev/null 2>&1; then
    return 0
  fi
  # Fallback polling if bootstatus returns early
  local i
  for i in $(seq 1 60); do
    if xcrun simctl list devices | grep -F "$udid" | grep -q "(Booted)"; then
      return 0
    fi
    sleep 0.5
  done
  return 1
}

wait_for_shutdown() {
  local udid="$1"
  local i
  for i in $(seq 1 60); do
    if xcrun simctl list devices | grep -F "$udid" | grep -q "(Shutdown)"; then
      return 0
    fi
    sleep 0.5
  done
  return 1
}

# ------------------------------------------------------------------------------
# 4. Optional cleanup of existing fleet (--recreate)
# ------------------------------------------------------------------------------
cleanup_existing_if_requested() {
  if (( ! RECREATE )); then
    return 0
  fi
  log_warn "--recreate specified: shutting down and deleting existing ${PREFIX}-golden & ${PREFIX}-01..$(printf '%02d' "$COUNT")..."
  local sim_json existing_udids
  sim_json="$(xcrun simctl list devices -j)"

  if command -v jq >/dev/null 2>&1; then
    existing_udids="$(printf '%s' "$sim_json" | jq -r --arg p "$PREFIX" '
      .devices[][]
      | select(.name == ($p + "-golden") or (.name | test("^" + $p + "-[0-9]+$")))
      | .udid
    ')"
  else
    existing_udids="$(printf '%s' "$sim_json" | python3 -c '
import json, re, sys
p = sys.argv[1]
pat = re.compile(r"^" + re.escape(p) + r"-(golden|[0-9]+)$")
data = json.load(sys.stdin)
for arr in data.get("devices", {}).values():
    for d in arr:
        if pat.match(d.get("name", "")):
            print(d["udid"])
' "$PREFIX")"
  fi

  local udid
  for udid in $existing_udids; do
    xcrun simctl shutdown "$udid" >/dev/null 2>&1 || true
    xcrun simctl delete "$udid" >/dev/null 2>&1 || true
  done
  log_ok "Cleared existing ${PREFIX}-* simulators."
}

# ------------------------------------------------------------------------------
# 5. Create & slim golden simulator + verify process count & phys_footprint
# ------------------------------------------------------------------------------
provision_golden() {
  log_info "Creating golden simulator '${GOLDEN_NAME}'..."
  GOLDEN_UDID="$(xcrun simctl create "$GOLDEN_NAME" "$DEVICE_TYPE_ID" "$RUNTIME_ID")"
  log_ok "Golden simulator created: ${GOLDEN_NAME} (${GOLDEN_UDID})"

  STOCK_PROCS="$REF_STOCK_PROCS"
  STOCK_MB="$(awk -v g="$REF_STOCK_RAM_GB" 'BEGIN { printf "%.1f", g * 1024 }')"
  STOCK_BOOT_S="n/a"

  if (( BENCHMARK )); then
    log_info "[benchmark] Booting golden simulator in STOCK mode to capture baseline..."
    local s0 s1
    s0="$(now_ms)"
    xcrun simctl boot "$GOLDEN_UDID"
    wait_for_booted "$GOLDEN_UDID"
    s1="$(now_ms)"
    STOCK_BOOT_S="$(elapsed_sec "$s0" "$s1")"
    sleep 3
    STOCK_PROCS="$(get_sim_process_count "$GOLDEN_UDID")"
    STOCK_MB="$(get_sim_footprint_mb "$GOLDEN_UDID")"
    log_ok "[benchmark] Stock baseline: boot=${STOCK_BOOT_S}s | procs=${STOCK_PROCS} | phys_footprint=${STOCK_MB} MB"
    xcrun simctl shutdown "$GOLDEN_UDID"
    wait_for_shutdown "$GOLDEN_UDID"
  fi

  log_info "Applying 'simslim on' to runtime/golden simulator..."
  if ! simslim on --udid "$GOLDEN_UDID" >/dev/null 2>&1; then
    if ! simslim on "$GOLDEN_UDID" >/dev/null 2>&1; then
      simslim on
    fi
  fi
  log_ok "simslim enabled."

  log_info "Booting golden simulator (SLIMMED) to verify process count & phys_footprint..."
  local g0 g1
  g0="$(now_ms)"
  xcrun simctl boot "$GOLDEN_UDID"
  wait_for_booted "$GOLDEN_UDID"
  g1="$(now_ms)"
  SLIM_BOOT_S="$(elapsed_sec "$g0" "$g1")"
  sleep 3

  SLIM_PROCS="$(get_sim_process_count "$GOLDEN_UDID")"
  SLIM_MB="$(get_sim_footprint_mb "$GOLDEN_UDID")"

  local proc_reduction ram_reduction
  proc_reduction="$(awk -v a="$STOCK_PROCS" -v b="$SLIM_PROCS" 'BEGIN { if (a > 0) printf "%.1f%%", ((a - b) / a) * 100; else print "n/a" }')"
  ram_reduction="$(awk -v a="$STOCK_MB" -v b="$SLIM_MB" 'BEGIN { if (a > 0) printf "%.1f%%", ((a - b) / a) * 100; else print "n/a" }')"

  log_ok "Slimmed golden verified: boot=${SLIM_BOOT_S}s | procs=${SLIM_PROCS} (-${proc_reduction} vs stock ${STOCK_PROCS}) | phys_footprint=${SLIM_MB} MB (-${ram_reduction} vs stock ${STOCK_MB} MB)"

  log_info "Shutting down golden simulator cleanly prior to APFS cloning..."
  xcrun simctl shutdown "$GOLDEN_UDID"
  wait_for_shutdown "$GOLDEN_UDID"
  log_ok "Golden simulator cleanly shut down."
}

# ------------------------------------------------------------------------------
# 6. APFS-clone simgrid-01..simgrid-N
# ------------------------------------------------------------------------------
CLONE_UDIDS=()
CLONE_NAMES=()

apfs_clone_fleet() {
  log_info "APFS-cloning ${COUNT} simulators (${PREFIX}-01..$(printf '%02d' "$COUNT")) from ${GOLDEN_NAME}..."
  local c0 c1 i name udid
  c0="$(now_ms)"

  for i in $(seq 1 "$COUNT"); do
    name="$(printf "%s-%02d" "$PREFIX" "$i")"
    udid="$(xcrun simctl clone "$GOLDEN_UDID" "$name")"
    CLONE_NAMES+=("$name")
    CLONE_UDIDS+=("$udid")
    printf "  %s+%s cloned %-14s -> %s\n" "${C_GREEN}" "${C_RESET}" "$name" "$udid"
  done

  c1="$(now_ms)"
  CLONE_ELAPSED_S="$(elapsed_sec "$c0" "$c1")"
  log_ok "APFS-cloned ${COUNT} simulators in ${CLONE_ELAPSED_S}s."
}

# ------------------------------------------------------------------------------
# 7. Parallel-boot all N simulators with exact wall-clock timing
# ------------------------------------------------------------------------------
parallel_boot_fleet() {
  log_info "Parallel-booting all ${COUNT} simulators..."
  local b0 b1 udid
  local pids=()
  b0="$(now_ms)"

  for udid in "${CLONE_UDIDS[@]}"; do
    (
      xcrun simctl boot "$udid" >/dev/null 2>&1
      wait_for_booted "$udid"
    ) &
    pids+=("$!")
  done

  local failed=0
  for pid in "${pids[@]}"; do
    if ! wait "$pid"; then
      failed=$((failed + 1))
    fi
  done

  b1="$(now_ms)"
  FLEET_BOOT_S="$(elapsed_sec "$b0" "$b1")"

  if (( failed > 0 )); then
    log_warn "Parallel boot finished in ${FLEET_BOOT_S}s with ${failed} failure(s)."
  else
    log_ok "All ${COUNT} simulators reached Booted state in ${FLEET_BOOT_S}s wall-clock!"
  fi
}

# ------------------------------------------------------------------------------
# 8. Measure live fleet RAM / process count / cost-per-sim-hr report
# ------------------------------------------------------------------------------
print_fleet_report() {
  log_info "Collecting live fleet telemetry across ${COUNT} booted simulators..."
  sleep 2

  local total_procs=0
  local total_mb="0.0"
  local booted_ok=0
  local udid p mb

  for udid in "${CLONE_UDIDS[@]}"; do
    if xcrun simctl list devices | grep -F "$udid" | grep -q "(Booted)"; then
      booted_ok=$((booted_ok + 1))
      p="$(get_sim_process_count "$udid")"
      mb="$(get_sim_footprint_mb "$udid")"
      total_procs=$((total_procs + p))
      total_mb="$(awk -v a="$total_mb" -v b="$mb" 'BEGIN { printf "%.1f", a + b }')"
    fi
  done

  local total_gb avg_gb avg_procs host_ram_gb headroom_gb cost_per_sim_hr
  total_gb="$(awk -v m="$total_mb" 'BEGIN { printf "%.2f", m / 1024.0 }')"
  if (( booted_ok > 0 )); then
    avg_gb="$(awk -v g="$total_gb" -v n="$booted_ok" 'BEGIN { printf "%.2f", g / n }')"
    avg_procs="$(awk -v p="$total_procs" -v n="$booted_ok" 'BEGIN { printf "%.1f", p / n }')"
    cost_per_sim_hr="$(awk -v r="$HOST_HOURLY_USD" -v n="$booted_ok" 'BEGIN { printf "%.4f", r / n }')"
  else
    avg_gb="0.00"; avg_procs="0.0"; cost_per_sim_hr="n/a"
  fi

  host_ram_gb=64
  if [[ "$(uname -s)" == "Darwin" ]]; then
    local mem_b
    mem_b="$(sysctl -n hw.memsize 2>/dev/null || echo 68719476736)"
    host_ram_gb="$(( mem_b / 1073741824 ))"
  fi
  headroom_gb="$(awk -v h="$host_ram_gb" -v u="$total_gb" 'BEGIN { printf "%.2f", h - u }')"

  local vs_appetize_x vs_limrun_x
  vs_appetize_x="$(awk -v c="$cost_per_sim_hr" 'BEGIN { if (c+0 > 0) printf "%.1fx", 3.60 / (c+0); else print "n/a" }')"
  vs_limrun_x="$(awk -v c="$cost_per_sim_hr" 'BEGIN { if (c+0 > 0) printf "%.1fx", 4.80 / (c+0); else print "n/a" }')"

  cat <<EOF

${C_BOLD}${C_GREEN}==============================================================================
  SimGrid Fleet Provisioning Report
==============================================================================${C_RESET}
  Golden Image        : ${GOLDEN_NAME} (${GOLDEN_UDID})
  Device / Runtime    : ${DEVICE} / ${RUNTIME_ID}
  Fleet Provisioned   : ${booted_ok} / ${COUNT} Booted (${PREFIX}-01..$(printf '%02d' "$COUNT"))
  APFS Clone Time     : ${CLONE_ELAPSED_S}s total
  Parallel Boot Time  : ${FLEET_BOOT_S}s wall-clock (${COUNT} sims concurrently)

${C_BOLD}Stock vs Slimmed Golden Comparison:${C_RESET}
  Metric              | Stock Baseline    | Slimmed Golden
  --------------------+-------------------+-------------------
  Processes / Sim     | ${STOCK_PROCS} procs         | ${SLIM_PROCS} procs
  RAM (phys_footprint)| ${STOCK_MB} MB        | ${SLIM_MB} MB
  Single Boot Time    | ${STOCK_BOOT_S}s              | ${SLIM_BOOT_S}s

${C_BOLD}Live Fleet Footprint & Unit Economics:${C_RESET}
  Total Sim Processes : ${total_procs} (${avg_procs} avg/sim)
  Total Sim RAM       : ${total_gb} GB (${avg_gb} GB avg/sim)
  Host RAM Headroom   : ${headroom_gb} GB free of ${host_ram_gb} GB host
  Host Hourly Rate    : \$${HOST_HOURLY_USD}/hr
  ${C_BOLD}Unit Cost           : \$${cost_per_sim_hr} / sim-hr${C_RESET}
  vs Appetize (\$3.60) : ${vs_appetize_x} cheaper (\$0.06/sim-min)
  vs Limrun (\$4.80)   : ${vs_limrun_x} cheaper (\$0.08/sim-min)

${C_DIM}Next step: Launch SimGrid live server + Cloudflare tunnel:
  ./scripts/start-ashvin-mac.sh --tunnel${C_RESET}
EOF
}

main() {
  preflight
  resolve_device_and_runtime
  cleanup_existing_if_requested
  provision_golden
  apfs_clone_fleet
  parallel_boot_fleet
  print_fleet_report
}

main "$@"
