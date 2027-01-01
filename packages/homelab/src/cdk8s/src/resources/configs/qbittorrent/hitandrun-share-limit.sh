#!/bin/bash
# Sets a per-torrent qBittorrent seeding-time limit computed from PrivateHD's
# Hit & Run formula (required seed time is a function of torrent size), so a
# torrent never stops seeding before it's tracker-compliant. qBittorrent's
# global GlobalMaxSeedingMinutes is a flat cap and under-shoots the formula
# for anything above ~50GB (a common size for this setup's UHD REMUX grabs).
#
# Usage:
#   hitandrun-share-limit.sh <hash>   Invoked by qBittorrent's AutoRun\OnTorrentAdded
#                                     hook with the new torrent's info hash (%I).
#   hitandrun-share-limit.sh --all    Backfill every currently-active torrent
#                                     (for torrents added before this hook existed).
#
# Formula (hours, x = size in GB):
#   x <= 1        : 72
#   1 < x < 50    : 72 + 2*x
#   x >= 50       : 100*ln(x) - 219.2023
set -euo pipefail

QBT_URL="http://localhost:8080"
LOG_PREFIX="hitandrun-share-limit"

log() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) [$LOG_PREFIX] $*"; }
err() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) [$LOG_PREFIX] ERROR: $*" >&2; }

# qBittorrent's WebAPI returns 200 for some endpoints (setShareLimits) and 204
# for others (auth/login) on success -- treat any 2xx as success.
is_success_status() {
  case "$1" in
    2??) return 0 ;;
    *) return 1 ;;
  esac
}

login() {
  local status
  status=$(curl -s -o /dev/null -w '%{http_code}' -c "$cookie_jar" \
    --data-urlencode "username=${QBT_USERNAME}" \
    --data-urlencode "password=${QBT_PASSWORD}" \
    "${QBT_URL}/api/v2/auth/login")
  if ! is_success_status "$status"; then
    err "auth/login failed (HTTP $status)"
    exit 1
  fi
}

# Required seeding hours per the formula above, given size in GB. Kept as a
# standalone function (not inlined) so the test suite can invoke it directly.
required_hours() {
  python3 -c "
import math, sys
gb = float(sys.argv[1])
if gb <= 1:
    hours = 72.0
elif gb < 50:
    hours = 72.0 + 2.0 * gb
else:
    hours = 100.0 * math.log(gb) - 219.2023
print(hours)
" "$1"
}

# How long OnTorrentAdded waits for a magnet's metadata (size) to arrive before
# giving up. Magnet adds fire OnTorrentAdded immediately, reporting size=0 until
# the DHT/peers deliver metadata; computing a limit at size=0 would persist the
# <=1GB 72h floor onto what may become a 50GB+ torrent. Overridable for tests.
METADATA_WAIT_SECONDS="${METADATA_WAIT_SECONDS:-300}"
METADATA_POLL_INTERVAL_SECONDS="${METADATA_POLL_INTERVAL_SECONDS:-5}"

# Routing only: these labels do not grant Media ownership or deletion authority.
# New Media submissions carry all signals atomically. Adopting an old transfer
# requires draining existing hook processes before changing its routing labels.
is_media_transfer() {
  jq -e '
    length == 1 and (.[0] |
      .category == "media" and .auto_tmm == false and
      (.tags | type == "string") and (.save_path | type == "string") and
      ([.tags | split(",")[] | gsub("^ +| +$"; "")] as $tags |
       "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}" as $uuid |
       (.save_path | capture("^/downloads/media/(?<id>" + $uuid + ")/?$")) as $path |
       ($tags | map(select(test("^media-" + $uuid + "$"))) | length) == 1 and
       ($tags | map(select(startswith("media-attempt-")))) == ["media-attempt-" + $path.id]))
  ' >/dev/null
}

read_torrent() {
  curl -fsS -b "$cookie_jar" "${QBT_URL}/api/v2/torrents/info?hashes=$1" \
    | jq -ce --arg hash "$1" '
      if length == 1 and (.[0].hash | ascii_downcase) == ($hash | ascii_downcase)
      then . else error("expected exactly the requested torrent") end
    '
}

apply_limit() {
  local hash="$1"
  local info size_bytes size_gb name ratio_limit hours minutes status waited=0

  while :; do
    if ! info=$(read_torrent "$hash"); then
      err "torrent ${hash} could not be identified via torrents/info; skipping"
      return 1
    fi
    if is_media_transfer <<<"$info"; then
      log "hash=${hash} routed to Media; leaving share limits unchanged"
      return 0
    fi

    size_bytes=$(echo "$info" | jq -r '.[0].size')
    name=$(echo "$info" | jq -r '.[0].name')
    if [ "$size_bytes" -gt 0 ]; then
      break
    fi
    if [ "$waited" -ge "$METADATA_WAIT_SECONDS" ]; then
      err "torrent ${hash} (${name}) still has no size metadata after ${waited}s (size=${size_bytes}); skipping — re-run with --all once metadata arrives"
      return 1
    fi
    log "hash=${hash} name=\"${name}\" awaiting size metadata (size=${size_bytes}), waited=${waited}s"
    sleep "$METADATA_POLL_INTERVAL_SECONDS"
    waited=$((waited + METADATA_POLL_INTERVAL_SECONDS))
  done

  # Pass the existing per-torrent ratio_limit straight through (Prowlarr/Sonarr/Radarr
  # already set this at grab time, e.g. 3.0) — we only add the seeding-time dimension.
  size_gb=$(python3 -c "print(${size_bytes} / 1e9)")
  hours=$(required_hours "$size_gb")
  minutes=$(python3 -c "import math; print(math.ceil(${hours} * 60))")

  # Re-observe after metadata waiting/calculation, immediately before mutation.
  # This narrows the handoff race; it cannot replace draining old hook processes.
  if ! info=$(read_torrent "$hash"); then
    err "torrent ${hash} could not be revalidated; skipping"
    return 1
  fi
  if is_media_transfer <<<"$info"; then
    log "hash=${hash} now routed to Media; leaving share limits unchanged"
    return 0
  fi
  ratio_limit=$(echo "$info" | jq -r '.[0].ratio_limit')

  status=$(curl -s -o /dev/null -w '%{http_code}' -b "$cookie_jar" \
    --data-urlencode "hashes=${hash}" \
    --data-urlencode "ratioLimit=${ratio_limit}" \
    --data-urlencode "seedingTimeLimit=${minutes}" \
    --data-urlencode "inactiveSeedingTimeLimit=-2" \
    --data-urlencode "shareLimitAction=Default" \
    "${QBT_URL}/api/v2/torrents/setShareLimits")

  if ! is_success_status "$status"; then
    err "setShareLimits failed for ${hash} (${name}), HTTP ${status}"
    return 1
  fi

  log "hash=${hash} name=\"${name}\" size_gb=$(printf '%.1f' "$size_gb") required_hours=$(printf '%.1f' "$hours") seeding_time_limit_min=${minutes} ratio_limit=${ratio_limit} shareLimitAction=Default http_status=${status}"
}

main() {
  : "${QBT_USERNAME:?QBT_USERNAME is required}"
  : "${QBT_PASSWORD:?QBT_PASSWORD is required}"

  cookie_jar=$(mktemp)
  trap 'rm -f "$cookie_jar"' EXIT

  login
  if [ "${1:-}" == "--all" ]; then
    local hashes failures=0
    hashes=$(curl -s -b "$cookie_jar" "${QBT_URL}/api/v2/torrents/info" | jq -r '.[].hash')
    while IFS= read -r hash; do
      [ -z "$hash" ] && continue
      apply_limit "$hash" || failures=$((failures + 1))
    done <<<"$hashes"
    if [ "$failures" -gt 0 ]; then
      err "${failures} torrent(s) failed to update"
      exit 1
    fi
  else
    local hash="${1:?usage: hitandrun-share-limit.sh <hash>|--all}"
    apply_limit "$hash"
  fi
}

# Only run main when executed directly — sourcing the file (as the test suite
# does, to exercise required_hours() in isolation) must not require
# QBT_USERNAME/QBT_PASSWORD or make any network calls.
if [ "${BASH_SOURCE[0]}" == "${0}" ]; then
  main "$@"
fi
