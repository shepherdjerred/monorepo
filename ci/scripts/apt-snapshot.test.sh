#!/usr/bin/env bash
# Every image installs OS packages from one dated archive.
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
APT_SNAPSHOT="${SCRIPT_DIR}/apt-snapshot.sh"
TEST_ROOT=$(mktemp -d)
trap 'rm -rf "$TEST_ROOT"' EXIT

fail() {
  echo "apt-snapshot: $1" >&2
  exit 1
}

date=$(sed -nE 's/^APT_SNAPSHOT_DATE=([0-9]{8})$/\1/p' "$APT_SNAPSHOT")
[[ -n "$date" ]] || fail "must declare APT_SNAPSHOT_DATE=YYYYMMDD for Renovate"
time="${date}T000000Z"

# A distribution this script does not know must fail, not float.
mkdir -p "$TEST_ROOT/unknown/etc/apt"
printf 'deb http://example.invalid/linux stable main\n' >"$TEST_ROOT/unknown/etc/apt/sources.list"
if bash "$APT_SNAPSHOT" "$TEST_ROOT/unknown" 2>"$TEST_ROOT/unknown.log"; then
  fail "must refuse when there is no source to pin"
fi
rg -Fq 'no Debian or Ubuntu apt source' "$TEST_ROOT/unknown.log" || fail "must explain the refusal"

root="$TEST_ROOT/image"
mkdir -p "$root/etc/apt/sources.list.d"
cat >"$root/etc/apt/sources.list.d/debian.sources" <<'SOURCES'
Types: deb
# http://snapshot.debian.org/archive/debian/20261005T000000Z
URIs: http://deb.debian.org/debian
Suites: trixie trixie-updates

Types: deb
URIs: https://deb.debian.org/debian-security/
Suites: trixie-security
SOURCES
cat >"$root/etc/apt/sources.list.d/ubuntu.sources" <<'SOURCES'
Types: deb
URIs: http://archive.ubuntu.com/ubuntu/
Suites: noble

Types: deb
URIs: http://security.ubuntu.com/ubuntu/
Suites: noble-security

Types: deb
URIs: http://ports.ubuntu.com/ubuntu-ports/
Suites: noble
SOURCES
cat >"$root/etc/apt/sources.list.d/llvm.list" <<'SOURCES'
deb [signed-by=/usr/share/keyrings/llvm.gpg] https://apt.llvm.org/noble/ llvm-toolchain-noble-23 main
SOURCES
cat >"$root/etc/apt/sources.list" <<'SOURCES'
# deb http://deb.debian.org/debian commented main
deb [arch=amd64] http://archive.ubuntu.com/ubuntu noble main
deb-src http://deb.debian.org/debian trixie main
deb http://snapshot.debian.org/archive/debian/20200101T000000Z trixie main
deb https://snapshot.ubuntu.com/ubuntu/20200101T000000Z noble main
SOURCES
chmod 0640 "$root/etc/apt/sources.list"

bash "$APT_SNAPSHOT" "$root"
cp -R "$root" "$TEST_ROOT/once"
bash "$APT_SNAPSHOT" "$root"
diff -r "$TEST_ROOT/once" "$root" || fail "must be idempotent"

for expected in \
  "URIs: http://snapshot.debian.org/archive/debian/$time" \
  "URIs: http://snapshot.debian.org/archive/debian-security/$time" \
  "URIs: http://snapshot.ubuntu.com/ubuntu/$time" \
  "deb [arch=amd64] http://snapshot.ubuntu.com/ubuntu/$time noble main" \
  "deb-src http://snapshot.debian.org/archive/debian/$time trixie main" \
  "deb http://snapshot.debian.org/archive/debian/$time trixie main" \
  "deb http://snapshot.ubuntu.com/ubuntu/$time noble main" \
  'deb [signed-by=/usr/share/keyrings/llvm.gpg] https://apt.llvm.org/noble/ llvm-toolchain-noble-23 main' \
  '# http://snapshot.debian.org/archive/debian/20261005T000000Z' \
  '# deb http://deb.debian.org/debian commented main' \
  'Acquire::Check-Valid-Until "false";'; do
  rg -Fqx "$expected" "$root/etc/apt" || fail "expected line missing: $expected"
done
if rg -n '^\s*(deb|deb-src|URIs:)\s.*(deb\.debian|archive\.ubuntu|security\.ubuntu|ports\.ubuntu|20200101)' "$root/etc/apt"; then
  fail "left an unpinned or old archive"
fi
[[ -n "$(find "$root/etc/apt/sources.list" -perm 0640)" ]] || fail "must preserve the sources file mode"

echo "apt-snapshot tests passed"
