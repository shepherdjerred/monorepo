#!/bin/bash
set -euo pipefail

# Xcode Cloud automatically runs ci_pre_xcodebuild.sh before archiving.
# Stamp CURRENT_PROJECT_VERSION dynamically in the generated project.pbxproj
# (all Info.plist files expand $(CURRENT_PROJECT_VERSION)) so tracked
# project.yml and project.pbxproj remain deterministic in git without
# relying on agvtool.
if [ -n "${CI_BUILD_NUMBER:-}" ] && [[ "${CI_BUILD_NUMBER}" =~ ^[1-9][0-9]*$ ]]; then
  facet_script_dir="$(cd "$(dirname "$0")" && pwd)"
  facet_pbxproj="$facet_script_dir/../TasksForObsidian.xcodeproj/project.pbxproj"
  if [ ! -f "$facet_pbxproj" ]; then
    echo "error: expected Xcode project at $facet_pbxproj" >&2
    exit 1
  fi
  CI_BUILD_NUMBER="$CI_BUILD_NUMBER" perl -0777 -i -pe '
    my $count = s/(CURRENT_PROJECT_VERSION\s*=\s*)[^;]+;/${1}$ENV{CI_BUILD_NUMBER};/g;
    die "error: no CURRENT_PROJECT_VERSION entries found in project.pbxproj\n" if $count == 0;
  ' "$facet_pbxproj"
fi
