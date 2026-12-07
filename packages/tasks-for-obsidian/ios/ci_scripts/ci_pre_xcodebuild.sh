#!/bin/bash
set -euo pipefail

# Xcode Cloud automatically runs ci_pre_xcodebuild.sh before archiving.
# Stamp CURRENT_PROJECT_VERSION dynamically during archive builds so tracked
# project.yml and project.pbxproj remain deterministic in git.
if [ -n "${CI_BUILD_NUMBER:-}" ] && [[ "${CI_BUILD_NUMBER}" =~ ^[1-9][0-9]*$ ]]; then
  facet_script_dir="$(cd "$(dirname "$0")" && pwd)"
  facet_ios_dir="$(cd "$facet_script_dir/.." && pwd)"
  cd "$facet_ios_dir"
  xcrun agvtool new-version -all "$CI_BUILD_NUMBER"
fi
