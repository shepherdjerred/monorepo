#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")/.."
swift build -c release -Xswiftc -warnings-as-errors
binary_directory=$(swift build -c release --show-bin-path)
mkdir -p dist
stage=$(mktemp -d "$PWD/dist/.machine-vitals.XXXXXX")
install_stage=

cleanup() {
  local directory
  for directory in "$stage" "$install_stage"; do
    if [[ -z "$directory" ]]; then continue; fi
    if [[ -e "$directory/previous.app" ]]; then
      echo "Previous app retained at $directory/previous.app" >&2
    else
      rm -rf -- "$directory"
    fi
  done
}
trap cleanup EXIT

app="$stage/Machine Vitals.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp Resources/Info.plist "$app/Contents/"
cp "$binary_directory/MachineVitals" "$app/Contents/MacOS/"
ditto "$binary_directory/MachineVitals_VitalsCore.bundle" \
  "$app/Contents/Resources/MachineVitals_VitalsCore.bundle"
plutil -lint "$app/Contents/Info.plist"
codesign --sign - --timestamp=none "$app"
codesign --verify --deep --strict "$app"

publish_bundle() {
  local source=$1 destination=$2
  local previous="${source%/*}/previous.app"
  if [[ -e "$destination" ]]; then
    local identifier
    identifier=$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$destination/Contents/Info.plist")
    if [[ "$identifier" != red.sjer.machine-vitals || -L "$destination" ]]; then
      echo "Refusing to replace a different application at $destination" >&2
      return 1
    fi
    mv "$destination" "$previous"
  fi
  if ! mv "$source" "$destination"; then
    if [[ -e "$previous" ]]; then mv "$previous" "$destination" || return 1; fi
    return 1
  fi
  if [[ -e "$previous" ]]; then rm -rf -- "$previous"; fi
}

output="$PWD/dist/Machine Vitals.app"
publish_bundle "$app" "$output"
if [[ "${1:-}" == --install ]]; then
  mkdir -p "$HOME/Applications"
  destination="$HOME/Applications/Machine Vitals.app"
  install_stage=$(mktemp -d "$HOME/Applications/.machine-vitals.XXXXXX")
  ditto "$output" "$install_stage/Machine Vitals.app"
  codesign --verify --deep --strict "$install_stage/Machine Vitals.app"
  is_installed_process() {
    [[ "$(ps -p "$1" -o comm=)" == "$destination/Contents/MacOS/MachineVitals" ]]
  }
  if running_pids=$(pgrep -x MachineVitals); then
    while IFS= read -r pid; do
      if ! is_installed_process "$pid"; then continue; fi
      kill -TERM "$pid"
      for ((attempt = 0; attempt < 40; attempt++)); do
        if ! is_installed_process "$pid"; then break; fi
        sleep 0.1
      done
      if is_installed_process "$pid"; then
        echo "Machine Vitals is still running, so the update was cancelled." >&2
        exit 1
      fi
    done <<<"$running_pids"
  elif [[ $? != 1 ]]; then
    exit 1
  fi
  publish_bundle "$install_stage/Machine Vitals.app" "$destination"
  open "$destination"
  echo "Installed $destination"
fi
