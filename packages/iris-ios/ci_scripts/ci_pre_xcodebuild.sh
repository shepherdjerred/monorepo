#!/bin/bash
set -euo pipefail

if ! [[ "${CI_BUILD_NUMBER:?Xcode Cloud did not supply a build number}" =~ ^[1-9][0-9]*$ ]]; then
  echo "error: Expected a positive integer Xcode Cloud build number" >&2
  exit 1
fi
cd "$(dirname "$0")/.."
printf 'CURRENT_PROJECT_VERSION = %s\n' "$CI_BUILD_NUMBER" > CloudBuildNumber.xcconfig
