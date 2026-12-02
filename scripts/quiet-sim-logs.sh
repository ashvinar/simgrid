#!/usr/bin/env bash
# Silences the simulator log subsystems that flood a busy fleet.
#
# iOS simulators run with live log streaming on (STREAM_LIVE), so every log line costs CPU three
# times: in the process that formats it, in the simulator's diagnosticd, and in the host's
# diagnosticd. Measured on ashvin-mac with choreo-16 driving all 16 simulators:
#   - dtuhidd (the HID daemon SimDeck injects input through) logs ~2,600 lines/s per simulator under
#     com.apple.dt.coredevice, 90% of all log volume
#   - turning that subsystem off cut the logging path (dtuhidd + diagnosticd + logd) from 3.9 to 2.3
#     cores and the time live streams spend frozen from 21% to 12%
# The setting is stored in the simulator and survives reboots, but not an erase or a fresh clone,
# so the launcher runs this on every start. It is idempotent.
#
# Usage: scripts/quiet-sim-logs.sh [--reset] [--prefix simgrid]
set -euo pipefail

SUBSYSTEMS=(com.apple.dt.coredevice)
PREFIX="${SIMGRID_PREFIX:-simgrid}"
MODE_ARGS=(--mode "level:off")

while [[ $# -gt 0 ]]; do
  case "$1" in
    --reset) MODE_ARGS=(--reset); shift ;;
    --prefix) PREFIX="$2"; shift 2 ;;
    --prefix=*) PREFIX="${1#*=}"; shift ;;
    -h|--help) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

udids="$(xcrun simctl list devices booted | grep -i -E "^[[:space:]]+${PREFIX}" | grep -oE '[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}' || true)"
if [[ -z "$udids" ]]; then
  echo "quiet-sim-logs: no booted simulators named ${PREFIX}*" >&2
  exit 0
fi

failed=0
count=0
for udid in $udids; do
  count=$((count + 1))
  for subsystem in "${SUBSYSTEMS[@]}"; do
    xcrun simctl spawn "$udid" log config --subsystem "$subsystem" "${MODE_ARGS[@]}" >/dev/null 2>&1 &
  done
done
for job in $(jobs -p); do
  wait "$job" || failed=$((failed + 1))
done

echo "quiet-sim-logs: ${MODE_ARGS[*]} for ${SUBSYSTEMS[*]} on ${count} simulator(s), ${failed} failed"
[[ "$failed" -eq 0 ]]
