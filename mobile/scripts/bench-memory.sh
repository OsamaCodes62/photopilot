#!/usr/bin/env bash
#
# Samples the PhotoPilot simulator process's resident memory while the decode
# benchmark runs. JS cannot see its own native memory — a decoded SkImage is
# native allocation that never appears to Hermes — so the only honest number
# for "what does caching N decoded images cost" is measured from outside.
#
# A simulator app is a normal process on the Mac, so `ps` can see it. On a
# physical device this script does not apply; use Instruments' Allocations
# template against the same benchmark.
#
# Usage:  ./scripts/bench-memory.sh [seconds] [interval]
# Then:   xcrun simctl openurl booted photopilot://bench
#
# Correlate the timestamps here against the [BENCH] markers Metro prints:
# HOLD-OPEN / HOLD-CLOSE bracket the window where N decoded images are alive.

set -euo pipefail

DURATION="${1:-60}"
INTERVAL="${2:-0.25}"

PID="$(pgrep -f 'PhotoPilot.app/PhotoPilot' | head -1 || true)"
if [ -z "$PID" ]; then
  echo "PhotoPilot is not running on the simulator. Launch it, then re-run." >&2
  exit 1
fi

echo "pid=$PID  duration=${DURATION}s  interval=${INTERVAL}s"
echo "time         rss_mb"

END=$(( $(date +%s) + DURATION ))
PEAK=0
while [ "$(date +%s)" -lt "$END" ]; do
  RSS_KB="$(ps -o rss= -p "$PID" 2>/dev/null | tr -d ' ' || true)"
  [ -z "$RSS_KB" ] && { echo "process gone"; break; }
  RSS_MB=$(( RSS_KB / 1024 ))
  [ "$RSS_MB" -gt "$PEAK" ] && PEAK=$RSS_MB
  printf '%s   %s\n' "$(date +%H:%M:%S.%N | cut -c1-12)" "$RSS_MB"
  sleep "$INTERVAL"
done
echo "peak_rss_mb=$PEAK"
