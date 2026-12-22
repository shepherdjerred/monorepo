#!/bin/bash
set -euo pipefail
unset GH_TOKEN

# The init container wrote this file only after checking the server signature
# and the Job/pod identity. It is mounted read-only in this container.
source_revision=$(/usr/local/bin/image-refresh-bun -e 'const x = await Bun.file("/verified/image-refresh.json").json(); if (typeof x.sourceRevision !== "string" || !/^[a-f0-9]{40}$/.test(x.sourceRevision)) throw new Error("Invalid verified source revision"); process.stdout.write(x.sourceRevision)')
export HOME=/workspace/home TMPDIR=/workspace/tmp DOCKER_CONFIG=/workspace/docker BUILDX_CONFIG=/workspace/buildx MISE_DATA_DIR=/workspace/mise
mkdir -p "$HOME" "$TMPDIR" "$DOCKER_CONFIG" "$BUILDX_CONFIG" "$MISE_DATA_DIR" /workspace/source
git init -q /workspace/source
git -C /workspace/source fetch --quiet --depth=1 https://github.com/shepherdjerred/monorepo.git "$source_revision"
git -C /workspace/source checkout --quiet --detach --force FETCH_HEAD
test "$(git -C /workspace/source rev-parse HEAD)" = "$source_revision"
cd /workspace/source
cp -Rsf /opt/mise/. "$MISE_DATA_DIR/"
(cd /opt/mise && find installs -mindepth 1 -maxdepth 2 ! -type d -exec cp -PT --remove-destination {} "$MISE_DATA_DIR"/{} \;)
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
mise trust .mise.toml
MISE_LOCKED=1 mise install --yes bun node gh jq helm argocd opentofu aqua:temporalio/cli github:theseus-rs/postgresql-binaries
tool_paths=$(mise bin-paths bun node gh jq helm argocd opentofu aqua:temporalio/cli github:theseus-rs/postgresql-binaries)
test -n "$tool_paths"
tool_path_list=$(printf '%s\n' "$tool_paths" | paste -sd: -)
export PATH="$tool_path_list:$PATH"
bun install --frozen-lockfile
# Generate only the workspace closure needed by the Linux image-refresh runner
# (generate-caddyfile, llm-models runtime, and protected-image-refresh); an
# unfiltered generate runs Windows-only tasknotes-windows (.NET restore) and
# OpenTofu binding generation.
bunx turbo run generate \
  --filter='@homelab/cdk8s...' \
  --filter='homelab...' \
  --filter='@shepherdjerred/delivery...' \
  --filter='@shepherdjerred/ops-model...' \
  --filter='@shepherdjerred/root-scripts...' \
  --filter='@shepherdjerred/llm-models...'
bun run --cwd packages/llm-models build:runtime
bun --no-install ci/scripts/reporting/dockerhub-env.ts
exec /usr/local/bin/image-refresh-bun /opt/image-refresh/run.mjs
