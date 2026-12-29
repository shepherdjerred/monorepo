#!/usr/bin/env bash
set -euo pipefail

cache=$1
control=$2
commit=$3
if [[ ! "$commit" =~ ^[a-f0-9]{40}$ ]]; then
  echo 'Source cache requires an exact Git commit SHA' >&2
  exit 1
fi
repository_key=$(printf '%s' 'https://github.com/shepherdjerred/monorepo.git' | sha256sum | cut -d ' ' -f 1)
snapshot="$cache/v1/$repository_key/$commit"
helper=/app/packages/woodpecker-config-extension/src/checkout/main.ts

# The emitter holds the shared GC lock for this entire script. Ready snapshots
# are immutable. A private compact checkout never publishes either, so it
# need not wait behind a full-history writer for the same train. The helper
# validates the marker and refuses to publish without the writer lock.
private_checkout() {
  [[ -f .ci-golden && ! -L .ci-golden && -z "${CI_PREPARED_PROFILE:-}" ]] || return 1
  case "${CI_SOURCE_COMPACT:-}" in
    true) [[ -d .git/ci-compact ]] ;;
    train | pages) [[ $(<.ci-golden) == *'"trainPack"'* ]] ;;
    *) return 1 ;;
  esac
}

if [[ -d "$snapshot" ]] || private_checkout; then
  exec bun "$helper" "$cache" "$commit"
fi

exec 9>"$control/$commit.lock"
flock --exclusive 9
# Another miss may have published while we waited. Release the writer lock
# before reading it; retain the shared GC lock inherited from our parent.
if [[ -d "$snapshot" ]]; then
  flock --unlock 9
  exec bun "$helper" "$cache" "$commit"
fi
# The claim's ceiling may refuse this miss's snapshot. The helper then unlocks
# descriptor 9, so the commit's other workflows fetch instead of queueing.
export CI_SOURCE_COMMIT_LOCK_FD=9
exec bun "$helper" "$cache" "$commit"
