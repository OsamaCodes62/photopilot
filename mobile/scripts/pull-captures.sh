#!/usr/bin/env bash
# Copies the generation traffic captures out of a booted iOS Simulator.
#
# Each run directory holds what the app sent and what it got back:
#
#   request.json        prompt, ids, dimensions, provider, endpoint
#   request-image.jpg   the exact pixels that were sent  (the "POST image")
#   request-mask.json   the painted mask, when there was one
#   timeline.json       submit / poll / stage transitions, ms from submit
#   response.json       dimensions, credits, elapsed, the outcome
#   response-image.jpg  the exact pixels that came back  (the "GET image")
#   error.json          written instead of response.* when the run failed
#
# Usage:
#   ./scripts/pull-captures.sh [destination]
#
# Default destination is ./captures. Set BUNDLE_ID to pull from a standalone
# build instead of Expo Go, and UDID to target a specific simulator.
set -euo pipefail

DEST="${1:-captures}"
BUNDLE_ID="${BUNDLE_ID:-host.exp.Exponent}"

if [ -n "${UDID:-}" ]; then
  DEVICE="$UDID"
else
  DEVICE="booted"
fi

CONTAINER=$(xcrun simctl get_app_container "$DEVICE" "$BUNDLE_ID" data 2>/dev/null) || {
  echo "Could not find $BUNDLE_ID on simulator '$DEVICE'." >&2
  echo "Is the simulator booted and the app installed? Set BUNDLE_ID / UDID to override." >&2
  exit 1
}

# Searched for rather than assumed. In a standalone build the app's documents
# directory IS Documents/, but Expo Go sandboxes every experience under
# Documents/ExponentExperienceData/@anonymous/<slug>-<id>/, so a hardcoded
# path finds nothing there — which is the configuration this is most often
# run against. Newest match wins, so re-publishing under a new experience id
# does not leave you reading a stale directory.
SRC=$(find "$CONTAINER/Documents" -type d -name photopilot-debug -maxdepth 6 2>/dev/null \
  | while read -r d; do echo "$(stat -f '%m' "$d") $d"; done \
  | sort -rn | head -1 | cut -d' ' -f2-)

if [ -z "$SRC" ] || [ ! -d "$SRC" ]; then
  echo "No captures found under $CONTAINER/Documents" >&2
  echo "Run a generation first, with EXPO_PUBLIC_CAPTURE_TRAFFIC=1 (the default in dev)." >&2
  exit 1
fi

echo "Found captures at $SRC"

mkdir -p "$DEST"
cp -R "$SRC/." "$DEST/"

echo "Copied captures to $DEST"
echo
# Newest last, so the run you just did is the one at the bottom of the list.
ls -1t "$DEST" | grep -v '^index.jsonl$' | tail -r | sed 's/^/  /'
