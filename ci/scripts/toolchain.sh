#!/usr/bin/env bash
# Toolchain preamble — `source`d as the first line of every pipeline step
# that runs repo tasks. On a current ci-base image `mise install` is a fast
# no-op; on a stale one (a PR just changed .mise.toml, or the image predates
# this pipeline) mise bootstraps itself and installs the missing tools at
# runtime, so a toolchain change never waits for the main-only image refresh.
set -eu
# pipefail is not POSIX (dash lacks it) and a step may run under /bin/sh.
# Enable it when the shell is bash; plain sh proceeds without.
case "${BASH_VERSION:-}" in "") ;; *) set -o pipefail ;; esac
CI_TOOLCHAIN_STARTED=$(date +%s)

# Step scratch belongs on the workflow's ZFS volume, not the container's
# writable layer: that layer is the CI node's OS disk (Talos /var), and
# per-run test scratch such as Scout's Postgres cluster and Gradle's
# dependency downloads was wearing it out. TMPDIR is sticky and
# world-writable like /tmp, because root-hosted tests run the Postgres server
# as nobody.
case "${CI_WORKSPACE:-}" in
  /woodpecker/*)
    export TMPDIR=/woodpecker/tmp
    mkdir -p "$TMPDIR"
    chmod 1777 "$TMPDIR"
    # Gradle's writable caches require lock-owner communication, which does
    # not work across step pods. Keep the home on this workflow's volume,
    # overriding shared paths emitted by older configuration extensions too.
    export GRADLE_USER_HOME=/woodpecker/gradle
    if [ -d "$PWD/.git/ci-gradle-seed/modules-2" ]; then
      export GRADLE_RO_DEP_CACHE="$PWD/.git/ci-gradle-seed"
    fi
    ;;
esac

# Cargo keeps its registry and Git checkouts under CARGO_HOME next to the
# rustup-managed toolchain, with no variable for the caches alone. Moving
# CARGO_HOME would move the toolchain too (and mise would reinstall it), so
# link just the two cache directories to the shared cache claim the emitter
# mounted. On an image layer the removal is a whiteout, not a copy-up.
if [ -n "${CI_CARGO_CACHE_DIR:-}" ]; then
  cargo_home="${CARGO_HOME:-$HOME/.cargo}"
  mkdir -p "$CI_CARGO_CACHE_DIR/registry" "$CI_CARGO_CACHE_DIR/git" "$cargo_home"
  for cargo_cache in registry git; do
    rm -rf "${cargo_home:?}/${cargo_cache}"
    ln -s "$CI_CARGO_CACHE_DIR/$cargo_cache" "$cargo_home/$cargo_cache"
  done
fi

# Cargo reads a per-package profile override only from a config file, never from
# CARGO_PROFILE_* variables. The pipeline sets CI_CARGO_DEPENDENCY_DEBUG so
# every non-workspace dependency drops debuginfo while workspace crates keep
# the debuginfo level its environment chooses. A config file in CARGO_HOME
# binds only CI steps, leaves the repository's Cargo.toml and a developer's
# builds alone, and does not move CARGO_HOME. `test` inherits these `dev`
# overrides. Fail on a config this script did not write rather than shadow it.
if [ -n "${CI_CARGO_DEPENDENCY_DEBUG:-}" ]; then
  cargo_home="${CARGO_HOME:-$HOME/.cargo}"
  cargo_ci_config=$(printf '[profile.dev.package."*"]\ndebug = "%s"\n' "$CI_CARGO_DEPENDENCY_DEBUG")
  if [ -e "$cargo_home/config.toml" ] \
    && [ "$(cat "$cargo_home/config.toml")" != "$cargo_ci_config" ]; then
    echo "toolchain: $cargo_home/config.toml exists and is not the CI dependency debuginfo override" >&2
    return 1
  fi
  mkdir -p "$cargo_home"
  printf '%s\n' "$cargo_ci_config" >"$cargo_home/config.toml"
fi

# Stale images without mise (the Playwright image) bootstrap the same release
# ci-base pins, so both read mise.lock's format identically.
# renovate: datasource=github-releases depName=jdx/mise
MISE_BOOTSTRAP_VERSION="v2026.12.6"
# An image baked before the pin carries an older mise that rejects the
# lockfile's format, so replace any mise older than the pin, not only a missing
# one. The bootstrap targets ~/.local/bin, which the PATH below puts first.
mise_current() {
  command -v mise >/dev/null || return 1
  installed=$(mise --version | awk 'NR == 1 {print $1}')
  [ -n "$installed" ] || return 1
  oldest=$(printf '%s\n%s\n' "${MISE_BOOTSTRAP_VERSION#v}" "$installed" | sort -V | head -n 1)
  [ "$oldest" = "${MISE_BOOTSTRAP_VERSION#v}" ]
}
# SHA-256 of the pinned release's portable musl archives, copied from its
# minisign-verified SHASUMS256.txt (the key ci/ci-image/Dockerfile pins).
# Checking against the repository rather than a manifest fetched at run time
# means the bootstrap neither depends on GitHub serving that manifest nor runs
# an unpinned installer script. Asset names carry the version, so a version
# bump without new checksums fails scripts/checks/deps/check-mise-lock-sync.ts.
MISE_BOOTSTRAP_SHA256="63f11b397341161da357890df744606eae4734f8adfa9253ffefc6c106590424  mise-v2026.12.6-linux-x64-musl.tar.gz
e32ee2b14b1576ec934e1faf711b087f2a38b85404cf47cda388bc5d22948986  mise-v2026.12.6-linux-arm64-musl.tar.gz"
install_bootstrap_mise() {
  case "$(uname -m)" in
    x86_64 | amd64) mise_arch=x64 ;;
    aarch64 | arm64) mise_arch=arm64 ;;
    *)
      echo "toolchain: no pinned mise bootstrap for $(uname -m)" >&2
      return 1
      ;;
  esac
  mise_asset="mise-${MISE_BOOTSTRAP_VERSION}-linux-${mise_arch}-musl.tar.gz"
  mise_download=$(mktemp -d)
  printf '%s\n' "$MISE_BOOTSTRAP_SHA256" \
    | awk -v asset="$mise_asset" '$2 == asset' >"$mise_download/SHA256SUMS"
  if [ ! -s "$mise_download/SHA256SUMS" ]; then
    echo "toolchain: no pinned checksum for $mise_asset" >&2
    return 1
  fi
  # The pinned checksum, not the host, authenticates the archive. Like the
  # upstream installer, prefer the release mirror and fall back to GitHub.
  curl -fsSL "https://mise.jdx.dev/${MISE_BOOTSTRAP_VERSION}/${mise_asset}" \
    -o "$mise_download/$mise_asset" \
    || curl -fsSL "https://github.com/jdx/mise/releases/download/${MISE_BOOTSTRAP_VERSION}/${mise_asset}" \
      -o "$mise_download/$mise_asset"
  (cd "$mise_download" && sha256sum -c SHA256SUMS)
  tar -xzf "$mise_download/$mise_asset" -C "$mise_download" mise/bin/mise
  mkdir -p "$HOME/.local/bin"
  mv "$mise_download/mise/bin/mise" "$HOME/.local/bin/mise"
  rm -rf "$mise_download"
}
mise_current || install_bootstrap_mise
if [ "$(id -u)" -eq 0 ]; then
  # Root-hosted tests drop Postgres server processes to nobody. Keep the
  # mise shims and installed binaries outside /root so that user can execute
  # them.
  export MISE_DATA_DIR=/opt/mise
fi
export PATH="/opt/mise/shims:$HOME/.local/bin:$HOME/.local/share/mise/shims:$PATH"
# Install exactly the URLs and checksums mise.lock records instead of asking
# api.github.com to resolve versions and release assets: those lookups draw on
# the same 5,000/hr bucket as every other CI and agent GitHub read. Locked mode
# fails on a tool the lockfile does not cover rather than resolving it.
export MISE_LOCKED=1
# mise's dotnet backend otherwise installs every SDK into one shared root under
# MISE_DATA_DIR and records each version as a symlink to it. A stale image's
# runtime install then leaves that symlink in the shared install claim while
# the SDK stays in the installing pod's image layer, so later pods see the
# version as installed without its SDK. Isolated installs keep each SDK inside
# its own install directory, which lives in the claim.
export MISE_DOTNET_ISOLATED=1
# Downloads and provenance checks can still reach GitHub; unauthenticated calls
# share the cluster egress IP's 60/hr limit, which CI exhausts immediately.
# Scope the download-only identity to mise itself instead of exporting a
# general GitHub token to every command the step runs.
mise_ci_unlocked() {
  if [ -n "${GITHUB_DOWNLOAD_TOKEN:-}" ]; then
    GITHUB_TOKEN="$GITHUB_DOWNLOAD_TOKEN" mise "$@"
  else
    mise "$@"
  fi
}
# Every step that mounts the shared mise install claim runs mise against the
# same installs directory. mise's per-tool lock files cover one tool's
# install, but `mise install` and `mise reshim` also rebuild every tool's
# runtime symlinks (remove, then recreate) outside them, so two pods starting
# together fail whichever loses the `rm` (pipeline 28378, AI-1850). Hold one
# exclusive lock on a file in the claim around every mise call instead. The
# claim is an OpenEBS ZFS LocalPV dataset bound to the CI node, so every pod
# that mounts it shares one kernel and flock(2) is authoritative there. The
# kernel drops the lock when its holder exits, so a crashed or evicted pod
# cannot wedge later steps; the bounded wait covers a holder that hangs alive.
# flock ships in util-linux, which ci-base and ci-playwright both install.
MISE_CLAIM_LOCK_WAIT_SECONDS=1200
# Take the claim lock on fd 9, which mise_ci opened on $mise_claim_lock.
mise_claim_lock_acquire() {
  flock --exclusive --nonblock 9 && return 0
  echo "toolchain: waiting for the shared mise claim lock, held by: $(cat "$mise_claim_lock")" >&2
  flock --exclusive --wait "$MISE_CLAIM_LOCK_WAIT_SECONDS" 9 && return 0
  echo "toolchain: gave up after ${MISE_CLAIM_LOCK_WAIT_SECONDS}s waiting for $mise_claim_lock, held by: $(cat "$mise_claim_lock")" >&2
  return 1
}
# Name the holder in the lock file for a waiter's log, or clear the record
# when no mise arguments follow. Truncating the file does not release the
# lock, which lives on the open file description.
mise_claim_lock_note() {
  if [ "$#" -eq 0 ]; then
    : >"$mise_claim_lock"
    return
  fi
  printf '%s pid %s step %s pipeline %s since %s: mise %s\n' \
    "$(uname -n)" "$$" "${CI_STEP_NAME:-unknown}" "${CI_PIPELINE_NUMBER:-unknown}" \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >"$mise_claim_lock"
}
mise_ci() {
  if [ -z "${MISE_INSTALLS_DIR:-}" ]; then
    # No shared claim: installs land in this container's own data directory.
    mise_ci_unlocked "$@"
    return
  fi
  mise_claim_lock="$(dirname "$MISE_INSTALLS_DIR")/.toolchain-mise.lock"
  (
    mise_claim_lock_acquire || exit 1
    mise_claim_lock_note "$@"
    mise_claim_status=0
    mise_ci_unlocked "$@" || mise_claim_status=$?
    mise_claim_lock_note
    exit "$mise_claim_status"
  ) 9>>"$mise_claim_lock"
}
mise trust .mise.toml

# Recursive `chmod a+rX` limited to the entries that lack those bits. GNU chmod
# issues the syscall even when the mode already matches, and on an image layer
# every such call copies the file up into the container's writable layer -- the
# CI node's OS disk. A current image already carries the bits, so this touches
# nothing; a stale image's runtime installs still get exposed.
expose_tree() {
  find "$1" \( \( -type d ! -perm -0555 \) -o \( -type f ! -perm -0444 \) \
    -o \( -type f -perm /0111 ! -perm -0555 \) \) -exec chmod a+rX {} +
}

expose_postgres_tools() {
  [ "$(id -u)" -eq 0 ] || return 0
  if [ -d "${MISE_DATA_DIR:-}/shims" ]; then
    # Root-hosted tests run the Postgres server as nobody. Runtime mise
    # installs inherit root's umask, so expose only the public shims and the
    # pinned Postgres installation to that test user.
    chmod a+rX "${MISE_DATA_DIR}" "${MISE_DATA_DIR}/shims"
    if [ -d "${MISE_DATA_DIR}/installs" ]; then
      chmod a+rX "${MISE_DATA_DIR}/installs"
    fi
    expose_tree "${MISE_DATA_DIR}/shims"
    if [ -d "${MISE_DATA_DIR}/installs/github-theseus-rs-postgresql-binaries" ]; then
      expose_tree "${MISE_DATA_DIR}/installs/github-theseus-rs-postgresql-binaries"
    fi
  fi
  # When the pipeline mounts the shared mise install claim, runtime installs
  # land under MISE_INSTALLS_DIR instead of MISE_DATA_DIR. The claim root and
  # installs directory are created by mise with root's umask, so open them and
  # a Postgres installed there the same way; other tools stay root-only.
  if [ -n "${MISE_INSTALLS_DIR:-}" ] && [ -d "$MISE_INSTALLS_DIR" ]; then
    chmod a+rX "$(dirname "$MISE_INSTALLS_DIR")" "$MISE_INSTALLS_DIR"
    if [ -d "${MISE_INSTALLS_DIR}/github-theseus-rs-postgresql-binaries" ]; then
      expose_tree "${MISE_INSTALLS_DIR}/github-theseus-rs-postgresql-binaries"
    fi
  fi
}

# Name where a stale image's runtime installs land, so a step log shows whether
# they reached the shared install claim or the container's writable layer (the
# CI node's OS disk).
echo "toolchain: runtime mise installs -> ${MISE_INSTALLS_DIR:-${MISE_DATA_DIR:-$HOME/.local/share/mise}/installs}"
case "${MISE_TOOLCHAIN_SCOPE:-full}" in
  preflight)
    mise_ci install --yes bun gitleaks
    mise_ci reshim
    ;;
  runtime)
    # SQLite-only lanes need Bun but must not resolve unrelated tools such as
    # the PostgreSQL binaries, which can exhaust the shared GitHub API quota.
    mise_ci install --yes bun
    mise_ci reshim
    ;;
  minecraft)
    # Paper smoke builds Java plugins and runs the Bun sidecar/client harness.
    # Unrelated Android and SwiftLint producers do not belong in its budget.
    mise_ci install --yes bun java gradle
    mise_ci reshim
    ;;
  tofu)
    # Grouped PR plan containers share installed workspace dependencies, but
    # each container still resolves its own pinned runtime from the CI image.
    # Node runs `cdktn get`, which generates the provider bindings the
    # synthesized stacks are checked against; its CLI does not run under Bun.
    # Go builds the repository-owned AsusWRT provider its stack validates with.
    mise_ci install --yes bun node opentofu go
    mise_ci reshim
    ;;
  automation)
    # Repository automation and remote image orchestration use these CLIs;
    # Docker/buildx and git are supplied by the pinned base image.
    mise_ci install --yes bun gh jq
    mise_ci reshim
    # Release-note refinement invokes gh from a login shell.
    GH_EXECUTABLE=$(mise_ci which gh)
    ln -sf "$GH_EXECUTABLE" /usr/local/bin/gh
    ;;
  deployment)
    # Helm/GitOps and site publication do not run the exhaustive test graph.
    mise_ci install --yes bun node gh jq helm argocd awscli
    mise_ci reshim
    ;;
  postgres)
    # The Playwright image carries browsers and Bun, but its refresh is
    # main-only: a PR that bumps .mise.toml would otherwise run E2E under a
    # stale Bun. Resolve the repo-pinned Bun at runtime (mise shims precede
    # /usr/local/bin on PATH, so the pin wins; a no-op on a fresh image).
    # Scout's Storybook preview must run under Node: Bun's HTTP response
    # stream can terminate the preview partway through the catalog suite.
    # Install the pinned Node runtime here so the `node` script cannot resolve
    # to Bun when the Playwright image lacks a mise-managed Node install.
    # Postgres binaries and the Temporal CLI ride along because this scope
    # skips the complete CI toolchain (which includes Rust/Cargo tools that
    # cannot build in that image). The Temporal CLI is a prebuilt aqua binary,
    # not a build, so it costs nothing extra here; the nightly Scout design
    # audit boots the real backend via scripts/dev/dev-web.ts, which spawns
    # `temporal server start-dev` unconditionally (dev-web-temporal.ts) and
    # has no way to run without it.
    mise_ci install --yes bun node 'github:theseus-rs/postgresql-binaries' 'aqua:temporalio/cli'
    mise_ci reshim
    expose_postgres_tools
    ;;
  full)
    mise_ci install --yes
    # The CI manifest runs Temporal workflow suites under Node rather than
    # Bun. A stale image can retain a broken install record for Node while
    # `mise install` otherwise succeeds, so repair that exact tool and prove
    # it resolves before allowing the manifest runner to start.
    if ! mise_ci where node; then
      mise_ci install --yes --force node
      mise_ci where node
    fi
    # A record written before isolated installs can still point at another
    # pod's shared .NET root; reinstall when the pinned SDK is absent.
    dotnet_version=$(mise_ci current dotnet)
    if [ ! -d "$(mise_ci where dotnet)/sdk/$dotnet_version" ]; then
      mise_ci install --yes --force dotnet
      test -d "$(mise_ci where dotnet)/sdk/$dotnet_version"
    fi
    expose_postgres_tools
    # Runtime installs can add a tool without creating its executable shim on a
    # stale ci-base image. Rebuild shims so commands such as gh are reachable
    # through the PATH exported above (release build 6529).
    mise_ci reshim
    # Public SDK bootstrap only; product behavior does not use environment vars.
    # Match ci/ci-image/Dockerfile and repair stale x86_64 images at runtime.
    export ANDROID_HOME=/opt/android-sdk
    export ANDROID_SDK_ROOT="$ANDROID_HOME"
    if [ "$(uname -s)" = Linux ] && [ "$(uname -m)" = x86_64 ]; then
      bash ci/scripts/android-sdk.sh
    fi
    # Codex executes tool calls through a login shell, whose /etc/profile can
    # replace PATH and hide mise shims (release build 6549). Expose the real
    # mise-managed binary on the login shell's stable system path.
    GH_EXECUTABLE=$(mise_ci which gh)
    ln -sf "$GH_EXECUTABLE" /usr/local/bin/gh

    # System tools the tasks shell out to that mise doesn't manage. Baked into
    # the fresh ci-base; bootstrapped here on a stale image. Step pods egress
    # only on TCP 443, so a stale image's plain-HTTP apt sources are switched
    # to HTTPS before every fallback update.
    ci_apt_install() {
      bash ci/scripts/apt-https.sh
      apt-get update -qq
      apt-get install -y -qq --no-install-recommends "$@"
    }
    if ! command -v rsync >/dev/null; then
      ci_apt_install rsync
    fi
    # RWF blind-review media tests exercise real encoding and metadata removal.
    # Install both executables on older images before the test manifest runs.
    if ! command -v ffmpeg >/dev/null || ! command -v ffprobe >/dev/null; then
      ci_apt_install ffmpeg
    fi
    ffmpeg -version >/dev/null
    ffprobe -version >/dev/null
    # Media exercises real archive extraction and lock-helper process death.
    # Prove both tools on stale images as well as newly baked ci-base images.
    if ! command -v ps >/dev/null; then
      ci_apt_install procps
    fi
    # Media subprocesses intentionally omit mise shims from their credential-free
    # PATH. Expose the exact pinned archive tool on that stable path, as for gh.
    SEVEN_ZIP_EXECUTABLE=$(mise_ci which 7zz)
    ln -sf "$SEVEN_ZIP_EXECUTABLE" /usr/local/bin/7zz
    ps --version >/dev/null
    7zz i >/dev/null
    if ! ldconfig -p | grep -F 'libxml2.so.2' >/dev/null; then
      ci_apt_install libxml2
    fi
    if ! ldconfig -p | grep -F 'libicuuc.so.' >/dev/null; then
      ci_apt_install libicu-dev
    fi
    # Verify capabilities even when the executable exists; stale static builds
    # skip configured rules. The shared producer exports only a private runtime.
    bash ci/scripts/swiftlint/bootstrap.sh
    ;;
  *)
    echo "Unknown MISE_TOOLCHAIN_SCOPE: ${MISE_TOOLCHAIN_SCOPE}" >&2
    false
    ;;
esac

# Emit only fixed-schema measurements. A maintenance request may intentionally
# check out a verified ancestor of Woodpecker's pipeline commit; verify its
# selected source against Git before reporting it as sourceSha.
CI_TOOLCHAIN_SOURCE=${CI_COMMIT_SHA:-}
if [ -n "${CI_MAINTENANCE_SOURCE:-}" ]; then
  case "$CI_MAINTENANCE_SOURCE" in
    *[!0-9a-f]*)
      echo "Invalid maintenance source" >&2
      false
      ;;
  esac
  if [ "${#CI_MAINTENANCE_SOURCE}" -ne 40 ] \
    || [ "${CI_PIPELINE_EVENT:-}" != manual ] \
    || [ -z "${CI_MAINTENANCE_KIND:-}" ]; then
    echo "Invalid maintenance source context" >&2
    false
  fi
  CI_TOOLCHAIN_HEAD=$(git rev-parse --verify 'HEAD^{commit}')
  if [ "$CI_TOOLCHAIN_HEAD" != "$CI_MAINTENANCE_SOURCE" ]; then
    echo "Maintenance source does not match checkout HEAD" >&2
    false
  fi
  CI_TOOLCHAIN_SOURCE=$CI_TOOLCHAIN_HEAD
fi
# Local shells without a CI commit do not produce pipeline evidence;
# malformed commit identifiers are never interpolated.
case "$CI_TOOLCHAIN_SOURCE" in
  '' | *[!0-9a-f]*) ;;
  *)
    if [ "${#CI_TOOLCHAIN_SOURCE}" -eq 40 ]; then
      CI_TOOLCHAIN_FINISHED=$(date +%s)
      printf 'CI_BOOTSTRAP_DIAGNOSTIC {"schemaVersion":1,"sourceSha":"%s","scope":"%s","elapsedSeconds":%s}\n' \
        "$CI_TOOLCHAIN_SOURCE" "${MISE_TOOLCHAIN_SCOPE:-full}" "$((CI_TOOLCHAIN_FINISHED - CI_TOOLCHAIN_STARTED))"
    fi
    ;;
esac
