#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
TOOLCHAIN="${SCRIPT_DIR}/toolchain.sh"
CI_IMAGE="${SCRIPT_DIR}/../ci-image/Dockerfile"
CI_PLAYWRIGHT_IMAGE="${SCRIPT_DIR}/../ci-playwright/Dockerfile"
BUN_INSTALL_WRAPPER="${SCRIPT_DIR}/bun-install.sh"
MACOS_NATIVE_ENV="${SCRIPT_DIR}/macos-native-env.sh"
REVIEW_GATE="${SCRIPT_DIR}/review-gate.sh"
BUN_CACHE_GC="${SCRIPT_DIR}/../../packages/homelab/src/cdk8s/src/resources/woodpecker/bun-cache-gc.sh"
MAC_CI_BOOTSTRAP="${SCRIPT_DIR}/../../packages/homelab/mac-ci/bootstrap.sh"
MAC_CI_PROVISIONER="${SCRIPT_DIR}/../../packages/homelab/mac-ci/provision-host.sh"
MACOS_LANES="${SCRIPT_DIR}/../../packages/woodpecker-config-extension/src/pipeline/lanes/macos.ts"

if ! rg -Fq 'mise_ci install --yes bun gitleaks' "$TOOLCHAIN"; then
  echo "Draft preflight must install only Bun and the secret scanner" >&2
  exit 1
fi

if ! rg -Fxq '    mise_ci install --yes bun node opentofu go' "$TOOLCHAIN"; then
  echo "OpenTofu containers must install only Bun, Node, OpenTofu and Go" >&2
  exit 1
fi

if ! awk '
  $0 ~ /^[[:space:]]*mise_ci install --yes[[:space:]]*$/ { install_line = NR }
  $0 ~ /^[[:space:]]*mise_ci reshim[[:space:]]*$/ { reshim_line = NR }
  $0 ~ /^[[:space:]]*GH_EXECUTABLE=\$\(mise_ci which gh\)[[:space:]]*$/ { gh_lookup_line = NR }
  $0 ~ /^[[:space:]]*ln -sf "\$GH_EXECUTABLE" \/usr\/local\/bin\/gh[[:space:]]*$/ { gh_link_line = NR }
  END {
    valid = install_line > 0
    valid = valid && reshim_line > install_line
    valid = valid && gh_lookup_line > reshim_line
    valid = valid && gh_link_line > gh_lookup_line
    if (!valid) {
      exit 1
    }
  }
' "$TOOLCHAIN"; then
  echo "toolchain must expose the installed gh binary to login shells" >&2
  exit 1
fi

if ! rg -Fq 'mise_ci where node' "$TOOLCHAIN" ||
  ! rg -Fq 'mise_ci install --yes --force node' "$TOOLCHAIN"; then
  echo "CI toolchain must repair and verify Node for manifest Node runtimes" >&2
  exit 1
fi

if ! rg -Fxq 'export MISE_DOTNET_ISOLATED=1' "$TOOLCHAIN" ||
  ! rg -Fq 'mise_ci install --yes --force dotnet' "$TOOLCHAIN"; then
  echo "CI toolchain must keep .NET SDKs inside the install claim and repair stale records" >&2
  exit 1
fi

if ! rg -Fq 'ln -sf "$(mise which gh)" /usr/local/bin/gh' "$CI_IMAGE" ||
  ! rg -Fq '&& gh --version' "$CI_IMAGE"; then
  echo "ci image must expose the mise-owned gh binary to login shells" >&2
  exit 1
fi

if ! rg -wq 'util-linux' "$CI_IMAGE" ||
  ! rg -Fq '&& flock --version' "$CI_IMAGE"; then
  echo "ci image must explicitly install and verify flock for cross-pod cache locking" >&2
  exit 1
fi

if ! rg -wq 'libxml2' "$CI_IMAGE" ||
  ! rg -Fq "libxml2.so.2" "$TOOLCHAIN"; then
  echo "CI toolchain must provide libxml2 for the mise-managed PostgreSQL binaries" >&2
  exit 1
fi

if ! rg -wq 'libicu72' "$CI_IMAGE" ||
  ! rg -Fq "libicuuc.so." "$TOOLCHAIN"; then
  echo "CI toolchain must provide libicu for culture-sensitive .NET RegexOracle execution" >&2
  exit 1
fi

if ! rg -Fq 'COPY ci/scripts/android-sdk.sh' "$CI_IMAGE" ||
  ! rg -Fq '"${TARGETARCH}" = amd64' "$CI_IMAGE" ||
  ! rg -Fq 'bash ci/scripts/android-sdk.sh' "$TOOLCHAIN"; then
  echo "CI Android bootstrap must be shared and scoped to supported x86_64 hosts" >&2
  exit 1
fi
if ! awk '
  /^  runtime\)/ { scope = "runtime" }
  /^  postgres\)/ { scope = "postgres" }
  /^  full\)/ { scope = "full" }
  /android-sdk.sh/ { if (scope != "full") exit 1; count++ }
  END { if (count != 1) exit 1 }
' "$TOOLCHAIN"; then
  echo "Android SDK bootstrap must preserve runtime/postgres toolchain scopes" >&2
  exit 1
fi
bash "${SCRIPT_DIR}/android-sdk.test.sh"
bash "${SCRIPT_DIR}/apt-https.test.sh"

if ! rg -Fq 'bash ci/scripts/swiftlint/bootstrap.sh' "$TOOLCHAIN" ||
  rg -Fq 'swiftlint-static' "$CI_IMAGE"; then
  echo "CI must bootstrap capability-checked SwiftLint instead of a SourceKit-disabled binary" >&2
  exit 1
fi
bash "${SCRIPT_DIR}/swiftlint/verify-capabilities.test.sh"
bash "${SCRIPT_DIR}/swiftlint/verify-runtime-libraries.test.sh"
bash "${SCRIPT_DIR}/swiftlint/install-runtime.test.sh"
bash "${SCRIPT_DIR}/swiftlint/extract-source.test.sh"
python3 "${SCRIPT_DIR}/swiftlint/validate-inputs.py" "${SCRIPT_DIR}/../.."

if rg -q 'playwright install|bun x' "$CI_PLAYWRIGHT_IMAGE" ||
  ! rg -Fq 'Bun.file("/ms-playwright/.docker-info").json()' "$CI_PLAYWRIGHT_IMAGE" ||
  ! rg -Fq 'typeof info.driverVersion !== "string"' "$CI_PLAYWRIGHT_IMAGE" ||
  ! rg -Fq 'chromium-*/chrome-linux*/chrome' "$CI_PLAYWRIGHT_IMAGE" ||
  ! rg -Fq 'firefox-*/firefox/firefox' "$CI_PLAYWRIGHT_IMAGE" ||
  ! rg -Fq 'webkit-*/minibrowser-gtk/MiniBrowser' "$CI_PLAYWRIGHT_IMAGE"; then
  echo "Playwright CI image must use the pinned browser inventory without runtime installation" >&2
  exit 1
fi

if ! rg -Fq "mise install --locked bun node 'github:theseus-rs/postgresql-binaries' 'aqua:temporalio/cli'" "$CI_PLAYWRIGHT_IMAGE" ||
  ! rg -Fq 'COPY .mise.toml mise.lock /workspace/' "$CI_PLAYWRIGHT_IMAGE" ||
  ! rg -Fq 'minisign -V -P "${MISE_MINISIGN_PUBLIC_KEY}"' "$CI_PLAYWRIGHT_IMAGE" ||
  ! rg -Fq 'id=github-download-token,env=GH_TOKEN,required=true' "$CI_PLAYWRIGHT_IMAGE"; then
  echo "Playwright CI must bake the locked signed toolchain with a build-only download credential" >&2
  exit 1
fi

if ! rg -Fq 'ARG MISE_MINISIGN_PUBLIC_KEY=' "$CI_IMAGE" ||
  ! rg -Fq 'minisign -V -P "${MISE_MINISIGN_PUBLIC_KEY}"' "$CI_IMAGE" ||
  ! rg -Fq 'checksum_line="$(grep -F "  ./${mise_asset}" SHASUMS256.txt)"' "$CI_IMAGE" ||
  rg -q '^ARG MISE_(AMD64|ARM64)_SHA256=' "$CI_IMAGE"; then
  echo "ci image must derive mise asset checksums from the signed release manifest" >&2
  exit 1
fi

if ! rg -Fq 'export TMPDIR=/woodpecker/tmp' "$TOOLCHAIN" ||
  ! rg -Fq 'chmod 1777 "$TMPDIR"' "$TOOLCHAIN" ||
  ! rg -Fq 'export GRADLE_USER_HOME=/woodpecker/gradle' "$TOOLCHAIN"; then
  echo "Woodpecker steps must keep temporary files and tool homes off the OS disk" >&2
  exit 1
fi
if ! rg -Fq 'ln -s "$CI_CARGO_CACHE_DIR/$cargo_cache" "$cargo_home/$cargo_cache"' "$TOOLCHAIN" ||
  rg -Fq 'export CARGO_HOME=' "$TOOLCHAIN"; then
  echo "toolchain must link Cargo's caches to the shared claim without moving CARGO_HOME" >&2
  exit 1
fi

# CI-only dependency debuginfo: Cargo has no environment form for a per-package
# profile override, so toolchain.sh writes it to CARGO_HOME's config file when
# the pipeline asks, and refuses to shadow a config it did not write. Run the
# block itself against a scratch CARGO_HOME.
cargo_debug_root=$(mktemp -d)
cargo_debug_block="$cargo_debug_root/block.sh"
awk '/^if \[ -n "\$\{CI_CARGO_DEPENDENCY_DEBUG:-\}" \]; then$/ { copying = 1 }
  copying { print }
  copying && /^fi$/ { exit }' "$TOOLCHAIN" >"$cargo_debug_block"
if [ ! -s "$cargo_debug_block" ]; then
  echo "toolchain.sh must write CI's dependency debuginfo override from CI_CARGO_DEPENDENCY_DEBUG" >&2
  exit 1
fi
expected_cargo_config=$'[profile.dev.package."*"]\ndebug = "none"'
rm -rf "$cargo_debug_root/cargo-home"
if ! env -u CI_CARGO_DEPENDENCY_DEBUG CARGO_HOME="$cargo_debug_root/cargo-home" \
  bash -c '. "$1"' _ "$cargo_debug_block" ||
  [ -e "$cargo_debug_root/cargo-home/config.toml" ]; then
  echo "toolchain.sh must not touch CARGO_HOME unless the pipeline asks for the override" >&2
  exit 1
fi
for _ in 1 2; do
  if ! CI_CARGO_DEPENDENCY_DEBUG=none CARGO_HOME="$cargo_debug_root/cargo-home" \
    bash -c 'set -eu; . "$1"' _ "$cargo_debug_block" ||
    [ "$(cat "$cargo_debug_root/cargo-home/config.toml")" != "$expected_cargo_config" ]; then
    echo "toolchain.sh must write the per-package dependency override, idempotently" >&2
    exit 1
  fi
done
printf '[build]\njobs = 1\n' >"$cargo_debug_root/cargo-home/config.toml"
if CI_CARGO_DEPENDENCY_DEBUG=none CARGO_HOME="$cargo_debug_root/cargo-home" \
  bash -c 'set -eu; . "$1"' _ "$cargo_debug_block" >"$cargo_debug_root/refusal.log" 2>&1 ||
  [ "$(cat "$cargo_debug_root/cargo-home/config.toml")" != $'[build]\njobs = 1' ]; then
  echo "toolchain.sh must refuse to overwrite a Cargo config it did not write" >&2
  exit 1
fi
rm -rf "$cargo_debug_root"

# A recursive chmod copies every image-layer file it visits into the
# container's writable layer, even when the mode already matches.
if rg -q 'chmod -R' "$TOOLCHAIN" ||
  ! rg -Fq 'expose_tree "${MISE_DATA_DIR}/installs/github-theseus-rs-postgresql-binaries"' "$TOOLCHAIN"; then
  echo "toolchain.sh must expose Postgres tools without a recursive chmod" >&2
  exit 1
fi
# Runtime installs on the shared mise claim need the same exposure, bounded to
# the claim root, the installs directory and the Postgres install.
if ! rg -Fq 'chmod a+rX "$(dirname "$MISE_INSTALLS_DIR")" "$MISE_INSTALLS_DIR"' "$TOOLCHAIN" ||
  ! rg -Fq 'expose_tree "${MISE_INSTALLS_DIR}/github-theseus-rs-postgresql-binaries"' "$TOOLCHAIN" ||
  rg -Fq 'export MISE_INSTALLS_DIR' "$TOOLCHAIN" ||
  ! rg -Fq 'export MISE_DATA_DIR=/opt/mise' "$TOOLCHAIN"; then
  echo "toolchain.sh must expose shared-claim Postgres installs while keeping MISE_DATA_DIR on the image" >&2
  exit 1
fi

if ! rg -Fq 'flock --shared 9' "$BUN_INSTALL_WRAPPER" ||
  ! rg -Fq 'bun install "$@"' "$BUN_INSTALL_WRAPPER" ||
  ! rg -Fq ') 9>"$CACHE_LOCK_FILE"' "$BUN_INSTALL_WRAPPER"; then
  echo "bun install wrapper must hold the shared cache lock for the complete install" >&2
  exit 1
fi

if rg -Fq 'BUN_INSTALL_LOCK_MODE=shared' "$REVIEW_GATE" ||
  ! rg -Fq '"$GATE_DIR/ci/scripts/bun-install.sh" --frozen-lockfile' "$REVIEW_GATE" ||
  ! rg -Fq -- "--filter '@shepherdjerred/root-scripts' --production" "$REVIEW_GATE"; then
  echo "main-sourced review gate must use an isolated production install" >&2
  exit 1
fi

# Woodpecker's local backend reads the step's `image` field as the
# interpreter. The native steps source
# macos-native-env.sh, so that field must stay `bash`.
if ! rg -Fq 'image: "bash"' "$MACOS_LANES"; then
  echo "macOS lanes must pin bash as the local-backend interpreter for macos-native-env.sh" >&2
  exit 1
fi
if ! rg -Fq 'evidence_root="$MACOS_CI_HOST_HOME/.woodpecker/evidence"' "$MACOS_LANES"; then
  echo "TaskNotes native failure evidence must survive Woodpecker's isolated HOME" >&2
  exit 1
fi
if ! rg -Fq 'WOODPECKER_BACKEND=local' "$MAC_CI_BOOTSTRAP" ||
  ! rg -Fq 'WOODPECKER_AGENT_LABELS=platform=darwin/' "$MAC_CI_BOOTSTRAP" ||
  ! rg -Fq 'PLUGIN_GIT_BIN="$HOME/.local/bin/plugin-git"' "$MAC_CI_BOOTSTRAP"; then
  echo "macOS agent must run the local backend and carry the label the native lanes select on" >&2
  exit 1
fi
if ! rg -Fq 'mise_current ||' "$TOOLCHAIN" ||
  ! rg -Fq 'sort -V' "$TOOLCHAIN"; then
  echo "toolchain must replace a mise older than MISE_BOOTSTRAP_VERSION" >&2
  exit 1
fi
if ! rg -Fq 'AGENT_BUILD_PATH="$HOME/.woodpecker/builds"' "$MAC_CI_BOOTSTRAP" ||
  ! rg -Fq 'mise settings set trusted_config_paths "$AGENT_BUILD_PATH"' "$MAC_CI_BOOTSTRAP" ||
  ! rg -Fq 'WOODPECKER_BACKEND_LOCAL_TEMP_DIR=$AGENT_BUILD_PATH' "$MAC_CI_BOOTSTRAP"; then
  echo "macOS bootstrap must trust the same checkout root it configures" >&2
  exit 1
fi
if ! rg -Fq 'RUST_VERSION="$(mise current --cd "$REPO_ROOT" rust)"' "$MAC_CI_BOOTSTRAP" ||
  ! rg -Fq 'mise exec --cd /tmp "rust@$RUST_VERSION" -- rustup target add' "$MAC_CI_BOOTSTRAP" ||
  ! rg -Fq 'aarch64-apple-darwin' "$MAC_CI_BOOTSTRAP" ||
  ! rg -Fq 'x86_64-apple-darwin' "$MAC_CI_BOOTSTRAP"; then
  echo "macOS bootstrap must install both TaskNotes universal Rust targets" >&2
  exit 1
fi
if ! rg -Fq 'displaysleep 0' "$MAC_CI_BOOTSTRAP" ||
  ! rg -Fq 'com.apple.screensaver idleTime -int 0' "$MAC_CI_BOOTSTRAP" ||
  ! rg -Fq 'sysadminctl -screenLock off -password -' "$MAC_CI_BOOTSTRAP"; then
  echo "macOS bootstrap must keep the accepted CI GUI session unlocked" >&2
  exit 1
fi
if ! rg -Fq 'sudo /usr/bin/automationmodetool enable-automationmode-without-authentication' "$MAC_CI_PROVISIONER" ||
  ! rg -Fq '/usr/bin/automationmodetool' "$MAC_CI_PROVISIONER"; then
  echo "macOS provisioner must configure passwordless Automation Mode" >&2
  exit 1
fi

TEST_ROOT=$(mktemp -d)
trap 'rm -rf "$TEST_ROOT"' EXIT
mkdir -p "$TEST_ROOT/bin" "$TEST_ROOT/cache/data" "$TEST_ROOT/control"

# Execute each narrow profile with recorded external commands. This catches
# accidental fallthrough to the full toolchain without downloading anything.
mkdir -p "$TEST_ROOT/profiles" "$TEST_ROOT/profile-home/.local/bin" \
  "$TEST_ROOT/profile-workspace/.git/ci-gradle-seed/modules-2"
cat >"$TEST_ROOT/profiles/mise" <<'EOF'
#!/usr/bin/env bash
# The fixture is always newer than the bootstrap minimum, so this unit test
# cannot fall through to downloading a real mise release.
if [ "$1" = --version ]; then
  printf '9999.0.0 toolchain-test-fixture\n'
  exit 0
fi
printf '%s\n' "$*" >>"$CI_PROFILE_COMMAND_LOG"
printf 'locked=%s\n' "${MISE_LOCKED:-}" >>"$CI_PROFILE_COMMAND_LOG"
if [ "$1" = which ]; then printf '/test/tools/gh\n'; fi
EOF
cat >"$TEST_ROOT/profiles/id" <<'EOF'
#!/usr/bin/env bash
printf '1000\n'
EOF
cat >"$TEST_ROOT/profiles/ln" <<'EOF'
#!/usr/bin/env bash
printf 'ln %s\n' "$*" >>"$CI_PROFILE_COMMAND_LOG"
EOF
cat >"$TEST_ROOT/profiles/curl" <<'EOF'
#!/usr/bin/env bash
echo "toolchain profile tests must not download tools" >&2
exit 1
EOF
chmod +x "$TEST_ROOT/profiles/"*
# toolchain.sh puts HOME/.local/bin ahead of the inherited PATH. Keep that
# location inside the fixture too, rather than selecting the host's real mise.
ln -s "$TEST_ROOT/profiles/mise" "$TEST_ROOT/profile-home/.local/bin/mise"
for profile in automation deployment tofu minecraft; do
  profile_log="$TEST_ROOT/$profile.log"
  HOME="$TEST_ROOT/profile-home" PATH="$TEST_ROOT/profiles:$PATH" \
    CI_WORKSPACE=/woodpecker/src/test CI_PROFILE_COMMAND_LOG="$profile_log" \
    GRADLE_USER_HOME=/woodpecker/gradle-home \
    CI_COMMIT_SHA=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa \
    MISE_TOOLCHAIN_SCOPE="$profile" bash -c '
      cd "$2"
      # Exercise the real Woodpecker preamble without writing to /woodpecker
      # on the test host. Other filesystem operations retain their behavior.
      mkdir() {
        if [ "$*" != "-p /woodpecker/tmp" ]; then command mkdir "$@"; fi
      }
      chmod() {
        if [ "$*" != "1777 /woodpecker/tmp" ]; then command chmod "$@"; fi
      }
      . "$1"
      test "$GRADLE_USER_HOME" = /woodpecker/gradle
      test "$GRADLE_RO_DEP_CACHE" = "$PWD/.git/ci-gradle-seed"
      test "$TMPDIR" = /woodpecker/tmp
    ' _ "$TOOLCHAIN" "$TEST_ROOT/profile-workspace" >"$profile_log.stdout"
  rg -q '^CI_BOOTSTRAP_DIAGNOSTIC \{"schemaVersion":1,"sourceSha":"a{40}","scope":"'"$profile"'","elapsedSeconds":[0-9]+\}$' "$profile_log.stdout"
  case "$profile" in
    automation) expected_tools='install --yes bun gh jq' ;;
    deployment) expected_tools='install --yes bun node gh jq helm argocd awscli' ;;
    tofu) expected_tools='install --yes bun node opentofu go' ;;
    minecraft) expected_tools='install --yes bun java gradle' ;;
  esac
  actual_tools=$(rg '^install ' "$profile_log")
  if [ "$actual_tools" != "$expected_tools" ]; then
    echo "unexpected tools for $profile: $actual_tools" >&2
    exit 1
  fi
  rg -Fxq reshim "$profile_log"
  if rg -q '^locked=$' "$profile_log"; then
    echo "$profile ran mise without locked mode" >&2
    exit 1
  fi
done
rg -Fxq 'ln -sf /test/tools/gh /usr/local/bin/gh' "$TEST_ROOT/automation.log"

# A maintenance checkout can intentionally be behind Woodpecker's branch tip.
# The diagnostic must name the checked-out source, never an unverified input.
cat >"$TEST_ROOT/profiles/git" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$CI_TEST_CHECKOUT_HEAD"
EOF
chmod +x "$TEST_ROOT/profiles/git"
maintenance_log="$TEST_ROOT/maintenance.log"
HOME="$TEST_ROOT/profile-home" PATH="$TEST_ROOT/profiles:$PATH" \
  CI_PROFILE_COMMAND_LOG="$maintenance_log" \
  CI_COMMIT_SHA=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa \
  CI_MAINTENANCE_SOURCE=cccccccccccccccccccccccccccccccccccccccc \
  CI_MAINTENANCE_KIND=ci-images CI_PIPELINE_EVENT=manual \
  CI_TEST_CHECKOUT_HEAD=cccccccccccccccccccccccccccccccccccccccc \
  MISE_TOOLCHAIN_SCOPE=automation bash -c 'cd "$2"; . "$1"' \
    _ "$TOOLCHAIN" "$TEST_ROOT/profile-workspace" >"$maintenance_log.stdout"
rg -q '^CI_BOOTSTRAP_DIAGNOSTIC \{"schemaVersion":1,"sourceSha":"c{40}","scope":"automation","elapsedSeconds":[0-9]+\}$' "$maintenance_log.stdout"
if HOME="$TEST_ROOT/profile-home" PATH="$TEST_ROOT/profiles:$PATH" \
  CI_PROFILE_COMMAND_LOG="$maintenance_log" \
  CI_COMMIT_SHA=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa \
  CI_MAINTENANCE_SOURCE=cccccccccccccccccccccccccccccccccccccccc \
  CI_MAINTENANCE_KIND=ci-images CI_PIPELINE_EVENT=manual \
  CI_TEST_CHECKOUT_HEAD=dddddddddddddddddddddddddddddddddddddddd \
  MISE_TOOLCHAIN_SCOPE=automation bash -c 'cd "$2"; . "$1"' \
    _ "$TOOLCHAIN" "$TEST_ROOT/profile-workspace" >"$maintenance_log.bad" 2>&1; then
  echo "toolchain accepted a maintenance source that differs from HEAD" >&2
  exit 1
fi
rg -Fq 'Maintenance source does not match checkout HEAD' "$maintenance_log.bad"

# A root-hosted step with the shared mise claim mounted: the preamble must open
# the claim root, its installs directory and the Postgres install there to the
# nobody test user and leave other tools and the downloads directory alone. On
# a host without the image's /opt/mise (a developer machine) it must also not
# create it; on the CI image, which carries /opt/mise, the preamble's own
# exposure of that tree runs as it does in every step, so only the claim branch
# is asserted there.
HOST_HAD_IMAGE_MISE=0
if [ -e /opt/mise ]; then
  HOST_HAD_IMAGE_MISE=1
fi
mkdir -p "$TEST_ROOT/root-bin"
cat >"$TEST_ROOT/root-bin/id" <<'EOF'
#!/usr/bin/env bash
printf '0\n'
EOF
chmod +x "$TEST_ROOT/root-bin/id"
# expose_tree uses GNU find's `-perm /mode`, which the Linux CI image has.
# BSD find spells it `-perm +mode`; translate on a host without GNU find so
# the fixture exercises the real function instead of skipping it.
HOST_FIND=$(command -v find)
if ! "$HOST_FIND" "$TEST_ROOT" -maxdepth 0 -perm /0111 >/dev/null 2>&1; then
  cat >"$TEST_ROOT/root-bin/find" <<'EOF'
#!/usr/bin/env bash
args=()
previous=""
for argument in "$@"; do
  if [ "$previous" = -perm ]; then
    case "$argument" in /*) argument="+${argument#/}" ;; esac
  fi
  args+=("$argument")
  previous="$argument"
done
exec "$CI_TEST_HOST_FIND" "${args[@]}"
EOF
  chmod +x "$TEST_ROOT/root-bin/find"
fi
MISE_CLAIM="$TEST_ROOT/mise-installs"
POSTGRES_INSTALL="$MISE_CLAIM/installs/github-theseus-rs-postgresql-binaries/17.2.0"
mkdir -p "$POSTGRES_INSTALL/bin" "$POSTGRES_INSTALL/lib" \
  "$MISE_CLAIM/installs/node/22.0.0/bin" "$MISE_CLAIM/downloads"
printf '#!/bin/sh\n' >"$POSTGRES_INSTALL/bin/pg_ctl"
printf 'lib\n' >"$POSTGRES_INSTALL/lib/libpq.so"
printf '#!/bin/sh\n' >"$MISE_CLAIM/installs/node/22.0.0/bin/node"
# mise created everything under root's umask: nothing is reachable by nobody.
find "$MISE_CLAIM" -type d -exec chmod 0700 {} +
find "$MISE_CLAIM" -type f -exec chmod 0600 {} +
chmod 0700 "$POSTGRES_INSTALL/bin/pg_ctl" "$MISE_CLAIM/installs/node/22.0.0/bin/node"
root_log="$TEST_ROOT/root.log"
HOME="$TEST_ROOT/profile-home" PATH="$TEST_ROOT/root-bin:$TEST_ROOT/profiles:$PATH" \
  CI_PROFILE_COMMAND_LOG="$root_log" CI_TEST_HOST_FIND="$HOST_FIND" \
  CI_COMMIT_SHA=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb \
  MISE_INSTALLS_DIR="$MISE_CLAIM/installs" \
  MISE_DOWNLOADS_DIR="$MISE_CLAIM/downloads" \
  MISE_SHARED_INSTALL_DIRS=/opt/mise/installs \
  MISE_TOOLCHAIN_SCOPE=postgres bash -c '
    cd "$2"
    . "$1"
    test "$MISE_DATA_DIR" = /opt/mise
    test "$MISE_INSTALLS_DIR" = "$3/installs"
  ' _ "$TOOLCHAIN" "$TEST_ROOT/profile-workspace" "$MISE_CLAIM" >"$root_log.stdout"
rg -q '^CI_BOOTSTRAP_DIAGNOSTIC \{"schemaVersion":1,"sourceSha":"b{40}","scope":"postgres","elapsedSeconds":[0-9]+\}$' "$root_log.stdout"
rg -Fxq 'install --yes bun node github:theseus-rs/postgresql-binaries aqua:temporalio/cli' "$root_log"
if [ "$HOST_HAD_IMAGE_MISE" -eq 0 ] && [ -e /opt/mise ]; then
  echo "toolchain.sh must not create /opt/mise when the image lacks it" >&2
  exit 1
fi
if [ -n "$(find "$MISE_CLAIM" "$MISE_CLAIM/installs" -maxdepth 0 ! -perm -0555)" ]; then
  echo "toolchain.sh must open the mise claim root and installs directory to the test user" >&2
  exit 1
fi
if [ -n "$(find "$MISE_CLAIM/installs/github-theseus-rs-postgresql-binaries" \
  \( -type d ! -perm -0555 \) -o \( -type f ! -perm -0444 \))" ]; then
  echo "toolchain.sh must make every shared-claim Postgres directory a+rX and file a+r" >&2
  exit 1
fi
if [ -z "$(find "$POSTGRES_INSTALL/bin/pg_ctl" -perm -0555)" ]; then
  echo "toolchain.sh must keep shared-claim Postgres executables runnable by the test user" >&2
  exit 1
fi
# Other tools and the downloads directory must stay unreachable by the nobody
# test user: no other-read or other-execute bit. Bit tests rather than an exact
# mode, because a pod volume's fsGroup can add group and setgid bits that the
# preamble never touches.
untouched=$(find "$MISE_CLAIM/installs/node" "$MISE_CLAIM/downloads" \
  "$MISE_CLAIM/installs/node/22.0.0/bin/node" -maxdepth 0 \
  \( -perm -0004 -o -perm -0001 \))
if [ -n "$untouched" ]; then
  echo "toolchain.sh must expose only the Postgres install on the shared mise claim; reachable by others:" >&2
  ls -ld "$MISE_CLAIM/installs/node" "$MISE_CLAIM/downloads" "$MISE_CLAIM/installs/node/22.0.0/bin/node" >&2
  exit 1
fi

cat >"$TEST_ROOT/bin/df" <<'EOF'
#!/usr/bin/env bash
printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\n'
printf 'cache 100 50 50 %s%% /cache\n' "$BUN_GC_TEST_USAGE"
EOF
cat >"$TEST_ROOT/bin/bun" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$BUN_GC_TEST_LOG"
printf '%s\n' "${BUN_TMPDIR:-}" >"$BUN_GC_TEST_LOG.tmpdir"
printf '%s\n' "${XDG_CACHE_HOME:-}" >"$BUN_GC_TEST_LOG.xdg"
printf '%s\n' "${BUN_INSTALL_CACHE_DIR:-}" >"$BUN_GC_TEST_LOG.cachedir"
EOF
cat >"$TEST_ROOT/bin/flock" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
chmod +x "$TEST_ROOT/bin/df" "$TEST_ROOT/bin/bun" "$TEST_ROOT/bin/flock"

touch "$TEST_ROOT/cache/data/below-threshold-marker"
mkdir -p "$TEST_ROOT/cache/tmp/interrupted"
touch "$TEST_ROOT/cache/tmp/interrupted/partial-extraction"
BUN_INSTALL_CACHE_DIR="$TEST_ROOT/cache/data" \
  BUN_CACHE_LOCK_FILE="$TEST_ROOT/control/.gc.lock" \
  BUN_CACHE_GC_THRESHOLD_PERCENT=60 \
  BUN_GC_TEST_USAGE=42 \
  BUN_GC_TEST_LOG="$TEST_ROOT/bun.log" \
  PATH="$TEST_ROOT/bin:$PATH" \
  "$BUN_CACHE_GC"
if [[ ! -e "$TEST_ROOT/cache/data/below-threshold-marker" ]]; then
  echo "bun cache collector must preserve a cache below its threshold" >&2
  exit 1
fi
if [[ -n $(find "$TEST_ROOT/cache/tmp" -mindepth 1 -print -quit) ]]; then
  echo "bun cache collector must clear interrupted extractions at every run" >&2
  exit 1
fi

mkdir -p "$TEST_ROOT/cache/data/nested"
touch "$TEST_ROOT/cache/data/nested/cache-entry"
BUN_INSTALL_CACHE_DIR="$TEST_ROOT/cache/data" \
  BUN_CACHE_LOCK_FILE="$TEST_ROOT/control/.gc.lock" \
  BUN_CACHE_GC_THRESHOLD_PERCENT=60 \
  BUN_GC_TEST_USAGE=75 \
  BUN_GC_TEST_LOG="$TEST_ROOT/bun.log" \
  PATH="$TEST_ROOT/bin:$PATH" \
  "$BUN_CACHE_GC"
if [[ -n $(find "$TEST_ROOT/cache/data" -mindepth 1 -print -quit) ]]; then
  echo "bun cache collector must remove every cache entry above its threshold" >&2
  exit 1
fi
if [[ ! -e "$TEST_ROOT/control/.gc.lock" ]]; then
  echo "bun cache collector must preserve the independent coordination lock" >&2
  exit 1
fi

: >"$TEST_ROOT/bun.log"
BUN_CACHE_LOCK_FILE="$TEST_ROOT/control/.gc.lock" \
  BUN_INSTALL_CACHE_DIR="$TEST_ROOT/cache/data" \
  BUN_INSTALL_LOCK_MODE=shared \
  BUN_GC_TEST_LOG="$TEST_ROOT/bun.log" \
  XDG_CACHE_HOME="$TEST_ROOT/outer-xdg" \
  PATH="$TEST_ROOT/bin:$PATH" \
  "$BUN_INSTALL_WRAPPER" --frozen-lockfile --filter example
if [[ $(<"$TEST_ROOT/bun.log") != "install --frozen-lockfile --filter example" ]]; then
  echo "bun install wrapper must preserve every install argument" >&2
  exit 1
fi
if [[ $(<"$TEST_ROOT/bun.log.tmpdir") != "$TEST_ROOT/cache/tmp" || ! -d "$TEST_ROOT/cache/tmp" ]]; then
  echo "shared Bun installs must extract on the cache volume, beside the data directory" >&2
  exit 1
fi
# ffmpeg-static's download cache lives under XDG_CACHE_HOME and never hits
# (AI-277): each install writes it to a private directory removed afterwards.
INSTALL_XDG=$(<"$TEST_ROOT/bun.log.xdg")
if [[ -z $INSTALL_XDG || $INSTALL_XDG == "$TEST_ROOT/outer-xdg" || -e $INSTALL_XDG ]]; then
  echo "Bun installs must use a private XDG cache directory that is removed afterwards" >&2
  exit 1
fi
if [[ $(<"$TEST_ROOT/bun.log.cachedir") != "$TEST_ROOT/cache/data" ]]; then
  echo "moving XDG_CACHE_HOME must not move the shared Bun cache" >&2
  exit 1
fi

: >"$TEST_ROOT/bun.log"
BUN_INSTALL_LOCK_MODE=local \
  BUN_GC_TEST_LOG="$TEST_ROOT/bun.log" \
  PATH="$TEST_ROOT/bin:$PATH" \
  "$BUN_INSTALL_WRAPPER" --frozen-lockfile --filter native-example
if [[ $(<"$TEST_ROOT/bun.log") != "install --frozen-lockfile --filter native-example" ]]; then
  echo "local Bun install mode must preserve every install argument" >&2
  exit 1
fi
if [[ -n $(<"$TEST_ROOT/bun.log.tmpdir") ]]; then
  echo "local Bun installs must keep Bun's default temporary directory" >&2
  exit 1
fi

# Bun's default cache follows XDG_CACHE_HOME when neither BUN_INSTALL nor
# BUN_INSTALL_CACHE_DIR is set, so isolating the install's XDG cache must pin it.
env -u BUN_INSTALL -u BUN_INSTALL_CACHE_DIR \
  BUN_INSTALL_LOCK_MODE=local \
  BUN_GC_TEST_LOG="$TEST_ROOT/bun.log" \
  XDG_CACHE_HOME="$TEST_ROOT/outer-xdg" \
  PATH="$TEST_ROOT/bin:$PATH" \
  "$BUN_INSTALL_WRAPPER" --frozen-lockfile
if [[ $(<"$TEST_ROOT/bun.log.cachedir") != "$TEST_ROOT/outer-xdg/.bun/install/cache" ]]; then
  echo "local Bun installs must keep Bun's XDG-derived cache when isolating XDG_CACHE_HOME" >&2
  exit 1
fi
env -u BUN_INSTALL_CACHE_DIR \
  BUN_INSTALL="$TEST_ROOT/bun-home" \
  BUN_INSTALL_LOCK_MODE=local \
  BUN_GC_TEST_LOG="$TEST_ROOT/bun.log" \
  XDG_CACHE_HOME="$TEST_ROOT/outer-xdg" \
  PATH="$TEST_ROOT/bin:$PATH" \
  "$BUN_INSTALL_WRAPPER" --frozen-lockfile
if [[ -n $(<"$TEST_ROOT/bun.log.cachedir") ]]; then
  echo "Bun installs rooted at BUN_INSTALL must not pin a cache directory" >&2
  exit 1
fi

: >"$TEST_ROOT/bun.log"
CI_BUN_INSTALL_BACKEND=copyfile BUN_INSTALL_LOCK_MODE=local \
  BUN_GC_TEST_LOG="$TEST_ROOT/bun.log" PATH="$TEST_ROOT/bin:$PATH" \
  "$BUN_INSTALL_WRAPPER" --frozen-lockfile
if [[ $(<"$TEST_ROOT/bun.log") != "install --frozen-lockfile --backend=copyfile" ]]; then
  echo "copyfile experiment must preserve install flags and select the requested backend" >&2
  exit 1
fi
if CI_BUN_INSTALL_BACKEND=unknown BUN_INSTALL_LOCK_MODE=local \
  BUN_GC_TEST_LOG="$TEST_ROOT/bun.log" PATH="$TEST_ROOT/bin:$PATH" \
  "$BUN_INSTALL_WRAPPER" --frozen-lockfile; then
  echo "unknown experimental Bun backends must fail" >&2
  exit 1
fi

if BUN_INSTALL_LOCK_MODE=local \
  BUN_CACHE_LOCK_FILE="$TEST_ROOT/control/.gc.lock" \
  BUN_GC_TEST_LOG="$TEST_ROOT/bun.log" \
  PATH="$TEST_ROOT/bin:$PATH" \
  "$BUN_INSTALL_WRAPPER" --frozen-lockfile; then
  echo "local Bun install mode must reject a shared lock path" >&2
  exit 1
fi

if BUN_INSTALL_LOCK_MODE=unknown \
  BUN_GC_TEST_LOG="$TEST_ROOT/bun.log" \
  PATH="$TEST_ROOT/bin:$PATH" \
  "$BUN_INSTALL_WRAPPER" --frozen-lockfile; then
  echo "Bun install wrapper must reject an unknown lock mode" >&2
  exit 1
fi

mkdir -p "$TEST_ROOT/home/.local/share/mise" "$TEST_ROOT/isolated-home"
cat >"$TEST_ROOT/bin/dscl" <<'EOF'
#!/usr/bin/env bash
printf 'NFSHomeDirectory: %s\n' "$CI_TEST_HOST_HOME"
EOF
chmod +x "$TEST_ROOT/bin/dscl"
HOME="$TEST_ROOT/isolated-home" \
  CI_TEST_HOST_HOME="$TEST_ROOT/home" \
  CI_TEST_ISOLATED_HOME="$TEST_ROOT/isolated-home" \
  BUN_CACHE_LOCK_FILE="$TEST_ROOT/control/.gc.lock" \
  TURBO_API=http://linux-cache.invalid \
  TURBO_CACHE=remote:rw \
  TURBO_SCM_BASE=origin/main \
  TURBO_TEAM=monorepo \
  TURBO_TELEMETRY_DISABLED=1 \
  TURBO_TOKEN=secret \
  PATH="$TEST_ROOT/bin:$PATH" \
  bash -c '
    set -euo pipefail
    source "$1"
    [[ "$BUN_INSTALL_LOCK_MODE" == "local" ]]
    [[ "$MISE_AUTO_INSTALL" == "0" ]]
    [[ "$MISE_NOT_FOUND_AUTO_INSTALL" == "0" ]]
    [[ "$HOME" == "$CI_TEST_ISOLATED_HOME" ]]
    [[ "$MACOS_CI_HOST_HOME" == "$CI_TEST_HOST_HOME" ]]
    [[ "$MISE_CONFIG_DIR" == "$CI_TEST_HOST_HOME/.config/mise" ]]
    [[ "$MISE_STATE_DIR" == "$CI_TEST_HOST_HOME/.local/state/mise" ]]
    [[ "$MISE_CACHE_DIR" == "$CI_TEST_HOST_HOME/Library/Caches/mise" ]]
    [[ "$MISE_DATA_DIR" == "$CI_TEST_HOST_HOME/.local/share/mise" ]]
    [[ "$RUSTUP_HOME" == "$CI_TEST_HOST_HOME/.rustup" ]]
    [[ "$CARGO_HOME" == "$CI_TEST_HOST_HOME/.cargo" ]]
    [[ "$BUN_INSTALL_CACHE_DIR" == "$CI_TEST_HOST_HOME/Library/Caches/Bun/install/cache" ]]
    [[ -z "${BUN_CACHE_LOCK_FILE+x}" ]]
    [[ -z "${TURBO_API+x}" ]]
    [[ -z "${TURBO_CACHE+x}" ]]
    [[ -z "${TURBO_SCM_BASE+x}" ]]
    [[ -z "${TURBO_TEAM+x}" ]]
    [[ -z "${TURBO_TELEMETRY_DISABLED+x}" ]]
    [[ -z "${TURBO_TOKEN+x}" ]]
  ' _ "$MACOS_NATIVE_ENV"

# A non-bash shell is simulated by unsetting BASH_VERSION rather than invoking
# /bin/sh, which is bash in POSIX mode on macOS and would still define it.
if bash -c 'unset BASH_VERSION; . "$1"' _ "$MACOS_NATIVE_ENV" \
  >"$TEST_ROOT/native-env-shell.log" 2>&1; then
  echo "macos-native-env.sh must refuse a shell that is not bash" >&2
  exit 1
fi
if ! rg -Fq 'requires bash' "$TEST_ROOT/native-env-shell.log"; then
  echo "macos-native-env.sh must name the bash requirement when it refuses" >&2
  exit 1
fi

echo "toolchain and cache-lifecycle tests passed"
