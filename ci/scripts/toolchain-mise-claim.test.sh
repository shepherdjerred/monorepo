#!/usr/bin/env bash
# The shared mise install claim (woodpecker-mise-installs) as toolchain.sh sees
# it: exposure of a claim-installed Postgres to the nobody test user, and one
# exclusive lock around every mise call across the steps that mount the claim.
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
TOOLCHAIN="${SCRIPT_DIR}/toolchain.sh"
CI_PLAYWRIGHT_IMAGE="${SCRIPT_DIR}/../ci-playwright/Dockerfile"

TEST_ROOT=$(mktemp -d)
trap 'rm -rf "$TEST_ROOT"' EXIT
# This suite runs in a CI step that mounts the real claim. Keep every fixture
# off it and its lock; each fixture names its own claim.
unset MISE_INSTALLS_DIR MISE_DOWNLOADS_DIR MISE_SHARED_INSTALL_DIRS

# Recorded stand-ins for the preamble's external commands. The mise fixture is
# newer than the bootstrap minimum, so nothing downloads a real release.
mkdir -p "$TEST_ROOT/profiles" "$TEST_ROOT/profile-home/.local/bin" "$TEST_ROOT/profile-workspace"
cat >"$TEST_ROOT/profiles/mise" <<'EOF'
#!/usr/bin/env bash
if [ "$1" = --version ]; then echo "9999.0.0 claim-fixture"; exit 0; fi
echo "$*" >>"$CI_PROFILE_COMMAND_LOG"
EOF
printf '%s\n' '#!/usr/bin/env bash' 'echo 1000' >"$TEST_ROOT/profiles/id"
printf '%s\n' '#!/usr/bin/env bash' 'echo "claim fixtures must not download" >&2' 'exit 1' \
  >"$TEST_ROOT/profiles/curl"
chmod +x "$TEST_ROOT/profiles/mise" "$TEST_ROOT/profiles/id" "$TEST_ROOT/profiles/curl"
ln -s "$TEST_ROOT/profiles/mise" "$TEST_ROOT/profile-home/.local/bin/mise"

# toolchain.sh serializes mise on the shared claim with util-linux flock, which
# both CI images carry. macOS has no flock(1); give a developer host the same
# fd-lock semantics through Perl's flock(2), so the fixtures below exercise the
# real lock instead of skipping it.
FLOCK_PATH_PREFIX=
if ! command -v flock >/dev/null; then
  mkdir -p "$TEST_ROOT/flock-bin"
  cat >"$TEST_ROOT/flock-bin/flock" <<'EOF'
#!/usr/bin/env perl
use strict;
use warnings;
use Fcntl qw(:flock);
use Time::HiRes qw(sleep time);
my ($nonblock, $wait, $fd) = (0, undef, undef);
while (@ARGV) {
  my $argument = shift @ARGV;
  if ($argument eq '--exclusive' || $argument eq '-x') { next }
  elsif ($argument eq '--nonblock' || $argument eq '-n') { $nonblock = 1 }
  elsif ($argument eq '--wait' || $argument eq '-w') { $wait = shift @ARGV }
  elsif ($argument =~ /^[0-9]+$/) { $fd = $argument }
  else { die "flock fixture: unsupported argument $argument\n" }
}
die "flock fixture: no file descriptor\n" unless defined $fd;
open(my $handle, '>>&=', $fd) or die "flock fixture: fd $fd: $!\n";
exit(flock($handle, LOCK_EX | LOCK_NB) ? 0 : 1) if $nonblock;
my $deadline = defined $wait ? time + $wait : undef;
until (flock($handle, LOCK_EX | LOCK_NB)) {
  exit 1 if defined $deadline && time >= $deadline;
  sleep 0.05;
}
exit 0;
EOF
  chmod +x "$TEST_ROOT/flock-bin/flock"
  FLOCK_PATH_PREFIX="$TEST_ROOT/flock-bin:"
fi

# A root-hosted step with the shared mise claim mounted: the preamble must open
# the claim root, its installs directory and the Postgres install there to the
# nobody test user and leave other tools and the downloads directory alone. On
# a host without the image's /opt/mise (a developer machine) it must also not
# create it; on the CI image, which carries /opt/mise, the preamble's own
# exposure of that tree runs as it does in every step, so only the claim branch
# is asserted there.
HOST_HAD_IMAGE_MISE=0
if [ -e /opt/mise ]; then
  HOST_HAD_IMAGE_MISE=1
fi
mkdir -p "$TEST_ROOT/root-bin"
cat >"$TEST_ROOT/root-bin/id" <<'EOF'
#!/usr/bin/env bash
printf '0\n'
EOF
chmod +x "$TEST_ROOT/root-bin/id"
# expose_tree uses GNU find's `-perm /mode`, which the Linux CI image has.
# BSD find spells it `-perm +mode`; translate on a host without GNU find so
# the fixture exercises the real function instead of skipping it.
HOST_FIND=$(command -v find)
if ! "$HOST_FIND" "$TEST_ROOT" -maxdepth 0 -perm /0111 >/dev/null 2>&1; then
  cat >"$TEST_ROOT/root-bin/find" <<'EOF'
#!/usr/bin/env bash
args=()
previous=""
for argument in "$@"; do
  if [ "$previous" = -perm ]; then
    case "$argument" in /*) argument="+${argument#/}" ;; esac
  fi
  args+=("$argument")
  previous="$argument"
done
exec "$CI_TEST_HOST_FIND" "${args[@]}"
EOF
  chmod +x "$TEST_ROOT/root-bin/find"
fi
MISE_CLAIM="$TEST_ROOT/mise-installs"
POSTGRES_INSTALL="$MISE_CLAIM/installs/github-theseus-rs-postgresql-binaries/17.2.0"
mkdir -p "$POSTGRES_INSTALL/bin" "$POSTGRES_INSTALL/lib" \
  "$MISE_CLAIM/installs/node/22.0.0/bin" "$MISE_CLAIM/downloads"
printf '#!/bin/sh\n' >"$POSTGRES_INSTALL/bin/pg_ctl"
printf 'lib\n' >"$POSTGRES_INSTALL/lib/libpq.so"
printf '#!/bin/sh\n' >"$MISE_CLAIM/installs/node/22.0.0/bin/node"
# mise created everything under root's umask: nothing is reachable by nobody.
find "$MISE_CLAIM" -type d -exec chmod 0700 {} +
find "$MISE_CLAIM" -type f -exec chmod 0600 {} +
chmod 0700 "$POSTGRES_INSTALL/bin/pg_ctl" "$MISE_CLAIM/installs/node/22.0.0/bin/node"
root_log="$TEST_ROOT/root.log"
HOME="$TEST_ROOT/profile-home" PATH="${FLOCK_PATH_PREFIX}$TEST_ROOT/root-bin:$TEST_ROOT/profiles:$PATH" \
  CI_PROFILE_COMMAND_LOG="$root_log" CI_TEST_HOST_FIND="$HOST_FIND" \
  CI_COMMIT_SHA=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb \
  MISE_INSTALLS_DIR="$MISE_CLAIM/installs" \
  MISE_DOWNLOADS_DIR="$MISE_CLAIM/downloads" \
  MISE_SHARED_INSTALL_DIRS=/opt/mise/installs \
  MISE_TOOLCHAIN_SCOPE=postgres bash -c '
    cd "$2"
    . "$1"
    test "$MISE_DATA_DIR" = /opt/mise
    test "$MISE_INSTALLS_DIR" = "$3/installs"
  ' _ "$TOOLCHAIN" "$TEST_ROOT/profile-workspace" "$MISE_CLAIM" >"$root_log.stdout"
rg -q '^CI_BOOTSTRAP_DIAGNOSTIC \{"schemaVersion":1,"sourceSha":"b{40}","scope":"postgres","elapsedSeconds":[0-9]+\}$' "$root_log.stdout"
rg -Fxq 'install --yes bun node github:theseus-rs/postgresql-binaries aqua:temporalio/cli' "$root_log"
if [ "$HOST_HAD_IMAGE_MISE" -eq 0 ] && [ -e /opt/mise ]; then
  echo "toolchain.sh must not create /opt/mise when the image lacks it" >&2
  exit 1
fi
if [ -n "$(find "$MISE_CLAIM" "$MISE_CLAIM/installs" -maxdepth 0 ! -perm -0555)" ]; then
  echo "toolchain.sh must open the mise claim root and installs directory to the test user" >&2
  exit 1
fi
if [ -n "$(find "$MISE_CLAIM/installs/github-theseus-rs-postgresql-binaries" \
  \( -type d ! -perm -0555 \) -o \( -type f ! -perm -0444 \))" ]; then
  echo "toolchain.sh must make every shared-claim Postgres directory a+rX and file a+r" >&2
  exit 1
fi
if [ -z "$(find "$POSTGRES_INSTALL/bin/pg_ctl" -perm -0555)" ]; then
  echo "toolchain.sh must keep shared-claim Postgres executables runnable by the test user" >&2
  exit 1
fi
# Other tools and the downloads directory must stay unreachable by the nobody
# test user: no other-read or other-execute bit. Bit tests rather than an exact
# mode, because a pod volume's fsGroup can add group and setgid bits that the
# preamble never touches.
untouched=$(find "$MISE_CLAIM/installs/node" "$MISE_CLAIM/downloads" \
  "$MISE_CLAIM/installs/node/22.0.0/bin/node" -maxdepth 0 \
  \( -perm -0004 -o -perm -0001 \))
if [ -n "$untouched" ]; then
  echo "toolchain.sh must expose only the Postgres install on the shared mise claim; reachable by others:" >&2
  ls -ld "$MISE_CLAIM/installs/node" "$MISE_CLAIM/downloads" "$MISE_CLAIM/installs/node/22.0.0/bin/node" >&2
  exit 1
fi

# Concurrent steps on the shared mise claim (AI-1850, pipeline 28378): mise
# rebuilds every tool's runtime symlinks outside its per-tool locks, so the
# preamble must serialize every mise call across steps that mount the claim.
# The stub records each call's critical section and flags any overlap with an
# atomic mkdir; a control run without the claim proves the stub detects one.
if rg -n '^[^#]*\bmise (install|reshim|uninstall|prune)\b' "$TOOLCHAIN"; then
  echo "toolchain.sh must mutate mise installs only through mise_ci, which holds the claim lock" >&2
  exit 1
fi
if ! rg -Fq '&& flock --version' "$CI_PLAYWRIGHT_IMAGE"; then
  echo "Playwright CI image must verify flock for the shared mise claim lock" >&2
  exit 1
fi
mkdir -p "$TEST_ROOT/lock-home/.local/bin" "$TEST_ROOT/lock-claim/installs"
cat >"$TEST_ROOT/lock-home/.local/bin/mise" <<'EOF'
#!/usr/bin/env bash
if [ "$1" = --version ]; then
  printf '9999.0.0 toolchain-test-fixture\n'
  exit 0
fi
if [ "$1" = trust ]; then exit 0; fi
if ! mkdir "$CI_TEST_CRITICAL_SECTION" 2>>"$CI_TEST_LOCK_LOG.mkdir"; then
  printf 'overlap %s %s\n' "$CI_TEST_RUNNER" "$*" >>"$CI_TEST_LOCK_LOG"
  sleep 0.5
  exit 0
fi
printf 'enter %s %s\n' "$CI_TEST_RUNNER" "$*" >>"$CI_TEST_LOCK_LOG"
sleep 0.5
printf 'leave %s %s\n' "$CI_TEST_RUNNER" "$*" >>"$CI_TEST_LOCK_LOG"
rmdir "$CI_TEST_CRITICAL_SECTION"
EOF
chmod +x "$TEST_ROOT/lock-home/.local/bin/mise"
run_lock_fixture() {
  local log=$1 runner=$2
  shift 2
  env "$@" HOME="$TEST_ROOT/lock-home" PATH="${FLOCK_PATH_PREFIX}$TEST_ROOT/profiles:$PATH" \
    CI_PROFILE_COMMAND_LOG="$TEST_ROOT/lock-profile.log" \
    CI_TEST_CRITICAL_SECTION="$TEST_ROOT/lock-critical" \
    CI_TEST_LOCK_LOG="$log" CI_TEST_RUNNER="$runner" \
    MISE_TOOLCHAIN_SCOPE=runtime \
    bash -c 'cd "$2"; . "$1"' _ "$TOOLCHAIN" "$TEST_ROOT/profile-workspace" \
    >"$log.$runner.stdout" 2>"$log.$runner.stderr"
}
run_concurrent_lock_fixtures() {
  local log=$1 runner
  shift
  local -a pids=()
  : >"$log"
  for runner in a b c; do
    run_lock_fixture "$log" "$runner" "$@" &
    pids+=("$!")
  done
  for runner in "${pids[@]}"; do
    wait "$runner"
  done
}

run_concurrent_lock_fixtures "$TEST_ROOT/unlocked.log" -u MISE_INSTALLS_DIR
if ! rg -q '^overlap ' "$TEST_ROOT/unlocked.log"; then
  echo "lock fixture must detect overlapping mise calls when no claim is mounted" >&2
  cat "$TEST_ROOT/unlocked.log" >&2
  exit 1
fi
if [ -e "$TEST_ROOT/lock-critical" ]; then
  echo "lock fixture left its critical-section marker behind" >&2
  exit 1
fi

run_concurrent_lock_fixtures "$TEST_ROOT/locked.log" \
  MISE_INSTALLS_DIR="$TEST_ROOT/lock-claim/installs"
if rg -q '^overlap ' "$TEST_ROOT/locked.log"; then
  echo "concurrent toolchain preambles on one mise claim must not overlap mise calls:" >&2
  cat "$TEST_ROOT/locked.log" >&2
  exit 1
fi
# Three preambles, each `install --yes bun` then `reshim`, strictly alternating.
if [ "$(rg -c '^enter ' "$TEST_ROOT/locked.log")" -ne 6 ] \
  || ! awk '
    $1 == "enter" { if (open) exit 1; open = $2 }
    $1 == "leave" { if (open != $2) exit 1; open = "" }
    END { if (open != "") exit 1 }
  ' "$TEST_ROOT/locked.log"; then
  echo "every mise call must run inside one exclusive critical section:" >&2
  cat "$TEST_ROOT/locked.log" >&2
  exit 1
fi
if [ -s "$TEST_ROOT/lock-claim/.toolchain-mise.lock" ]; then
  echo "a released claim lock must not keep naming its last holder" >&2
  exit 1
fi

# A holder that dies without cleanup leaves its record but not its lock: the
# kernel drops the lock with the process, so the next preamble proceeds.
(
  PATH="${FLOCK_PATH_PREFIX}$PATH" flock --exclusive 9
  printf 'crashed-holder\n' >"$TEST_ROOT/lock-claim/.toolchain-mise.lock"
  exec sleep 30
) 9>>"$TEST_ROOT/lock-claim/.toolchain-mise.lock" &
crashed_holder=$!
for _ in $(seq 100); do
  if rg -Fq crashed-holder "$TEST_ROOT/lock-claim/.toolchain-mise.lock"; then break; fi
  sleep 0.05
done
if ! rg -Fq crashed-holder "$TEST_ROOT/lock-claim/.toolchain-mise.lock"; then
  echo "crashed-holder fixture never took the claim lock" >&2
  exit 1
fi
kill -9 "$crashed_holder"
if wait "$crashed_holder"; then
  echo "crashed-holder fixture must die from SIGKILL" >&2
  exit 1
fi
: >"$TEST_ROOT/recovered.log"
run_lock_fixture "$TEST_ROOT/recovered.log" solo \
  MISE_INSTALLS_DIR="$TEST_ROOT/lock-claim/installs"
if [ "$(rg -c '^leave solo ' "$TEST_ROOT/recovered.log")" -ne 2 ]; then
  echo "a crashed holder must not wedge the shared mise claim lock" >&2
  exit 1
fi

# A live holder that never releases: the wait is bounded and names the holder.
mkdir -p "$TEST_ROOT/lock-timeout-bin"
cat >"$TEST_ROOT/lock-timeout-bin/flock" <<'EOF'
#!/usr/bin/env bash
exit 1
EOF
chmod +x "$TEST_ROOT/lock-timeout-bin/flock"
printf 'ci-node pid 7 step hung-step pipeline 1 since 2026-01-01T00:00:00Z: mise install --yes\n' \
  >"$TEST_ROOT/lock-claim/.toolchain-mise.lock"
: >"$TEST_ROOT/timeout.log"
if env HOME="$TEST_ROOT/lock-home" PATH="$TEST_ROOT/lock-timeout-bin:$TEST_ROOT/profiles:$PATH" \
  CI_PROFILE_COMMAND_LOG="$TEST_ROOT/lock-profile.log" \
  CI_TEST_CRITICAL_SECTION="$TEST_ROOT/lock-critical" \
  CI_TEST_LOCK_LOG="$TEST_ROOT/timeout.log" CI_TEST_RUNNER=timeout \
  MISE_INSTALLS_DIR="$TEST_ROOT/lock-claim/installs" MISE_TOOLCHAIN_SCOPE=runtime \
  bash -c 'cd "$2"; . "$1"' _ "$TOOLCHAIN" "$TEST_ROOT/profile-workspace" \
  >"$TEST_ROOT/timeout.stdout" 2>"$TEST_ROOT/timeout.stderr"; then
  echo "toolchain.sh must fail when the shared mise claim lock never frees" >&2
  exit 1
fi
if [ -s "$TEST_ROOT/timeout.log" ] \
  || ! rg -Fq 'gave up after 1200s' "$TEST_ROOT/timeout.stderr" \
  || ! rg -Fq 'held by: ci-node pid 7 step hung-step' "$TEST_ROOT/timeout.stderr"; then
  echo "a timed-out claim lock must skip mise and name its holder:" >&2
  cat "$TEST_ROOT/timeout.stderr" >&2
  exit 1
fi

echo "shared mise claim tests passed"
