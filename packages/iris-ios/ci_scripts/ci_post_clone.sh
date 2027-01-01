#!/bin/bash
set -euo pipefail

cd "${CI_PRIMARY_REPOSITORY_PATH:?Xcode Cloud did not supply the repository path}"
mise_native="$CI_PRIMARY_REPOSITORY_PATH/packages/tasks-for-obsidian/ios/ci_scripts/mise-native.sh"
"$mise_native" trust "$CI_PRIMARY_REPOSITORY_PATH/.mise.toml"
"$mise_native" install --locked --yes aqua:yonaskolb/XcodeGen
export MISE_EXEC_AUTO_INSTALL=false
"$mise_native" exec -- xcodegen generate --spec packages/iris-ios/project.yml --project packages/iris-ios
