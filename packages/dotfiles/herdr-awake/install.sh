#!/bin/bash
set -euo pipefail

source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
label=com.jerred.herdr-awake
helper=/Library/PrivilegedHelperTools/$label
plist=/Library/LaunchDaemons/$label.plist
marker=/var/db/$label.pending
mode=${1:-install}

case "$mode" in
  install | --uninstall)
    if [[ $EUID != 0 || -z ${SUDO_UID:-} || $SUDO_UID == 0 || $SUDO_UID == *[!0-9]* ]]; then
      echo "Run sudo /bin/bash $source_dir/install.sh ${1:-} from the Herdr user's account." >&2
      exit 1
    fi
    client_uid=$SUDO_UID
    ;;
  --validate) client_uid=$(/usr/bin/id -u) ;;
  *)
    echo "Usage: install.sh [--validate|--uninstall]" >&2; exit 2
    ;;
esac

stop_job() {
  if /bin/launchctl print "system/$label" >/dev/null 2>&1; then
    /bin/launchctl bootout "system/$label"
  fi
  if [[ -f "$marker" ]]; then
    /usr/bin/pmset -a disablesleep 0
    /usr/bin/pmset -g | /usr/bin/awk '$1 == "SleepDisabled" && $2 == 1 { failed = 1 } END { exit failed }'
    /bin/rm -- "$marker"
  fi
}

if [[ "$mode" == --uninstall ]]; then
  stop_job
  /bin/rm -f -- "$helper" "$plist"
  exit
fi

scratch=$(/usr/bin/mktemp -d /private/tmp/herdr-awake.XXXXXXXX)
trap '/bin/rm -f -- "$scratch/helper" "$scratch/job.plist"; /bin/rmdir -- "$scratch"' EXIT
/usr/bin/swiftc -O -o "$scratch/helper" "$source_dir/main.swift"
cat >"$scratch/job.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key>
  <array><string>$helper</string><string>$client_uid</string></array>
  <key>KeepAlive</key><true/>
  <key>Sockets</key>
  <dict>
    <key>Awake</key>
    <dict>
      <key>SockType</key><string>stream</string>
      <key>SockPathName</key><string>/var/run/herdr-awake.sock</string>
      <key>SockPathMode</key><integer>438</integer>
    </dict>
  </dict>
  <key>StandardErrorPath</key><string>/var/log/$label.log</string>
</dict>
</plist>
EOF
/usr/bin/plutil -lint "$scratch/job.plist"
[[ "$mode" == install ]] || exit 0

stop_job
/usr/bin/install -d -o root -g wheel -m 0755 /Library/PrivilegedHelperTools
/usr/bin/install -o root -g wheel -m 0755 "$scratch/helper" "$helper"
/usr/bin/install -o root -g wheel -m 0644 "$scratch/job.plist" "$plist"
/bin/launchctl bootstrap system "$plist"
