#!/usr/bin/env bash
# Prove a swift-format binary is the pinned version, accepts formatted Swift and
# rejects unformatted Swift. `--pinned-version` prints the version it must be:
# the Swift release of the builder image in pins.json, which ships the binary.
set -euo pipefail

swift_format_binary=${1:?swift-format executable or --pinned-version is required}
swift_format_pins=${2:?pins.json is required}
swift_format_version=$(
  python3 - "$swift_format_pins" <<'PY'
import json
import pathlib
import re
import sys

builder = json.loads(pathlib.Path(sys.argv[1]).read_text(encoding="utf-8"))["builderImage"]
match = re.match(r"docker\.io/library/swift:(\d+\.\d+\.\d+)-", builder)
if match is None:
    raise SystemExit(f"No Swift version in the builder image {builder}")
print(match[1])
PY
)
if [[ "$swift_format_binary" == --pinned-version ]]; then
  printf '%s\n' "$swift_format_version"
  exit 0
fi

swift_format_actual=$("$swift_format_binary" --version)
if [[ "$swift_format_actual" != "$swift_format_version" ]]; then
  echo "swift-format is $swift_format_actual; the pinned version is $swift_format_version" >&2
  exit 1
fi
swift_format_config='{"version":1,"indentation":{"spaces":4}}'
printf 'func canary() {\n    print(1)\n}\n' \
  | "$swift_format_binary" lint --strict --configuration "$swift_format_config" -
if swift_format_findings=$(printf 'func canary() {\n  print(1)\n}\n' \
  | "$swift_format_binary" lint --strict --configuration "$swift_format_config" - 2>&1) \
  || [[ "$swift_format_findings" != *'[Indentation]'* ]]; then
  echo "swift-format did not report unformatted Swift: $swift_format_findings" >&2
  exit 1
fi
echo "swift-format $swift_format_version: accepts formatted and rejects unformatted Swift"
