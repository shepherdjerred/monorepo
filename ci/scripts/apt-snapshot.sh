#!/usr/bin/env bash
# Pin apt to one dated Debian or Ubuntu archive, so the same commit installs the
# same OS packages. Dockerfiles bind-mount this script into their first apt step:
# BuildKit hashes its content, so changing the date reruns exactly those steps.
# Idempotent. The optional argument is a filesystem root for tests.
set -euo pipefail
shopt -s nullglob

# Renovate follows Debian's dated image tags, 30 days behind. The same date
# applies to every Debian and Ubuntu release.
# A base image built after this date can hold newer libraries than the archive,
# and apt then reports broken dependencies: use an older base or a newer date.
# renovate: datasource=custom.debian-image-dates depName=apt-snapshot versioning=regex:^(?<major>\d{8})$
APT_SNAPSHOT_DATE=20261206

apt_snapshot_root="${1:-}"
apt_snapshot_time="${APT_SNAPSHOT_DATE}T000000Z"
# Plain HTTP works before ca-certificates exists; apt verifies signatures.
apt_snapshot_debian="http://snapshot.debian.org/archive"
apt_snapshot_ubuntu="http://snapshot.ubuntu.com/ubuntu"

# Rewrite active sources only. Third-party archives and comments stay as-is.
apt_snapshot_active='^[[:space:]]*((deb|deb-src)[[:space:]]|URIs:)'
apt_snapshot_distro=""
for apt_snapshot_file in \
  "$apt_snapshot_root/etc/apt/sources.list" \
  "$apt_snapshot_root"/etc/apt/sources.list.d/*.list \
  "$apt_snapshot_root"/etc/apt/sources.list.d/*.sources; do
  [[ -f "$apt_snapshot_file" ]] || continue
  apt_snapshot_rewritten=$(sed -E "/$apt_snapshot_active/{
    s#https?://(deb|security)\.debian\.org/(debian-security|debian)/?([[:space:]]|\$)#$apt_snapshot_debian/\2/$apt_snapshot_time\3#g
    s#https?://snapshot\.debian\.org/archive/(debian-security|debian)/[0-9TZ]+/?([[:space:]]|\$)#$apt_snapshot_debian/\1/$apt_snapshot_time\2#g
    s#https?://(archive|security)\.ubuntu\.com/ubuntu/?([[:space:]]|\$)#$apt_snapshot_ubuntu/$apt_snapshot_time\2#g
    s#https?://ports\.ubuntu\.com(/ubuntu-ports)?/?([[:space:]]|\$)#$apt_snapshot_ubuntu/$apt_snapshot_time\2#g
    s#https?://snapshot\.ubuntu\.com/ubuntu/[0-9TZ]+/?([[:space:]]|\$)#$apt_snapshot_ubuntu/$apt_snapshot_time\1#g
  }" "$apt_snapshot_file")
  # Write through the existing inode so ownership and mode are preserved.
  printf '%s\n' "$apt_snapshot_rewritten" >"$apt_snapshot_file"
  case "$apt_snapshot_rewritten" in
    *"$apt_snapshot_debian"/*"/$apt_snapshot_time"*) apt_snapshot_distro=debian ;;
    *"$apt_snapshot_ubuntu/$apt_snapshot_time"*) apt_snapshot_distro=ubuntu ;;
  esac
done
if [[ -z "$apt_snapshot_distro" ]]; then
  echo "apt-snapshot: found no Debian or Ubuntu apt source to pin" >&2
  exit 1
fi

# An old archive's index is past its expiry date by design.
mkdir -p "$apt_snapshot_root/etc/apt/apt.conf.d"
printf '%s\n' 'Acquire::Check-Valid-Until "false";' 'Acquire::Retries "5";' \
  >"$apt_snapshot_root/etc/apt/apt.conf.d/99snapshot"

# snapshot.ubuntu.com redirects to HTTPS, which bare Ubuntu images cannot verify
# yet. Fetch only ca-certificates without TLS verification: apt still checks the
# archive's signature, so its contents stay authenticated.
if [[ -z "$apt_snapshot_root" && "$apt_snapshot_distro" == ubuntu &&
  ! -s /etc/ssl/certs/ca-certificates.crt ]]; then
  apt_snapshot_bootstrap=(-o "Acquire::https::snapshot.ubuntu.com::Verify-Peer=false")
  apt-get "${apt_snapshot_bootstrap[@]}" update -qq
  apt-get "${apt_snapshot_bootstrap[@]}" install -y -qq --no-install-recommends ca-certificates
fi
