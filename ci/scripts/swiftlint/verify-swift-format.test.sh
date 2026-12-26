#!/usr/bin/env bash
set -euo pipefail
swift_format_test_root=$(mktemp -d)
trap 'rm -rf "$swift_format_test_root"' EXIT
swift_format_test_script=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/verify-swift-format.sh
printf '{"builderImage":"docker.io/library/swift:6.4.3-jammy@sha256:0"}\n' >"$swift_format_test_root/pins.json"
printf '{"builderImage":"docker.io/library/debian:12"}\n' >"$swift_format_test_root/foreign.json"

# A fake swift-format whose mode decides what it gets wrong.
cat >"$swift_format_test_root/swift-format" <<'SH'
#!/usr/bin/env bash
mode=$(<"$(dirname "$0")/mode")
if [[ "$1" == --version ]]; then
  if [[ "$mode" == wrong-version ]]; then echo 6.4.4; else echo 6.4.3; fi
  exit 0
fi
[[ "$mode" != rejects-all ]] || exit 1
[[ "$mode" != accepts-all ]] || exit 0
grep -q '^    print' && exit 0
[[ "$mode" == silent ]] || echo '<stdin>:2:1: error: [Indentation] indent by 2 spaces'
exit 1
SH
chmod +x "$swift_format_test_root/swift-format"

[[ $(bash "$swift_format_test_script" --pinned-version "$swift_format_test_root/pins.json") == 6.4.3 ]]
printf 'valid\n' >"$swift_format_test_root/mode"
bash "$swift_format_test_script" "$swift_format_test_root/swift-format" "$swift_format_test_root/pins.json"
if bash "$swift_format_test_script" --pinned-version "$swift_format_test_root/foreign.json" \
  >"$swift_format_test_root/log" 2>&1; then
  echo "swift-format verification accepted a builder image without a Swift version" >&2
  exit 1
fi
for swift_format_test_mode in wrong-version rejects-all accepts-all silent; do
  printf '%s\n' "$swift_format_test_mode" >"$swift_format_test_root/mode"
  if bash "$swift_format_test_script" "$swift_format_test_root/swift-format" "$swift_format_test_root/pins.json" \
    >"$swift_format_test_root/log" 2>&1; then
    echo "swift-format verification accepted $swift_format_test_mode" >&2
    exit 1
  fi
done
echo "swift-format verification controls passed: seven cases"
