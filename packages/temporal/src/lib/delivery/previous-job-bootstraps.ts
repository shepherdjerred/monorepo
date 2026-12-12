import { DELIVERY_ARCHIVE_ENDPOINT } from "#shared/delivery-job.ts";

/**
 * Bootstraps of earlier releases, accepted only when adopting or recovering a
 * Job one of them created; a new Job always runs DELIVERY_JOB_BOOTSTRAP.
 * Remove an entry once no retained Job or recovery receipt can still name it.
 */
export const PREVIOUS_DELIVERY_JOB_BOOTSTRAPS: readonly string[] = [
  // Prepared a fresh emptyDir workspace on the OS disk for every Job.
  String.raw`set -euo pipefail
unset OP_SERVICE_ACCOUNT_TOKEN
mkdir -p /workspace/source /workspace/home /workspace/tmp /workspace/bin /workspace/mise
cp -Rs /opt/mise/. /workspace/mise/
(cd /opt/mise && find installs -mindepth 1 -maxdepth 2 ! -type d -exec cp -PT --remove-destination {} /workspace/mise/{} \;)
export MISE_DATA_DIR=/workspace/mise
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
git init -q /workspace/source
git -C /workspace/source fetch --quiet --depth=1 https://github.com/shepherdjerred/monorepo.git "$DELIVERY_SOURCE_REVISION"
git -C /workspace/source checkout --quiet --detach FETCH_HEAD
test "$(git -C /workspace/source rev-parse HEAD)" = "$DELIVERY_SOURCE_REVISION"
cd /workspace/source
mise trust .mise.toml
MISE_LOCKED=1 mise install --yes bun node gh jq helm argocd awscli opentofu aqua:temporalio/cli github:theseus-rs/postgresql-binaries
tool_paths=$(mise bin-paths bun node gh jq helm argocd awscli opentofu aqua:temporalio/cli github:theseus-rs/postgresql-binaries)
test -n "$tool_paths"
export PATH="$(echo "$tool_paths" | paste -sd:):$PATH"
recipe=$(jq -er '.recipe' <<< "$DELIVERY_JOB_REQUEST")
if [ "$recipe" = worker-images ]; then
  bun install --frozen-lockfile --production --filter=@shepherdjerred/temporal
else
  bun install --frozen-lockfile
  bunx turbo run generate --filter=@shepherdjerred/temporal^...
  bun run --cwd packages/llm-models build:runtime
  bun build packages/toolkit/src/index.ts --compile --external ffmpeg-static --outfile=/workspace/bin/toolkit
  export PATH="/workspace/bin:$PATH"
fi
if [ "$recipe" = test ]; then
  test_workspace=$(jq -er '.input.workspace' <<< "$DELIVERY_JOB_REQUEST")
  bunx turbo run generate --filter="{./$test_workspace}..."
fi
archive_uri=$(jq -r '.input.archive.uri // empty' <<< "$DELIVERY_JOB_REQUEST")
if [ -n "$archive_uri" ]; then
  archive_digest=$(jq -er '.input.archive.digest' <<< "$DELIVERY_JOB_REQUEST")
  mkdir -p /workspace/stack
  AWS_ACCESS_KEY_ID="$DELIVERY_ARCHIVE_READER_ACCESS_KEY_ID" AWS_SECRET_ACCESS_KEY="$DELIVERY_ARCHIVE_READER_SECRET_ACCESS_KEY" AWS_DEFAULT_REGION=us-east-1 AWS_REQUEST_CHECKSUM_CALCULATION=WHEN_REQUIRED AWS_RESPONSE_CHECKSUM_VALIDATION=WHEN_REQUIRED aws --endpoint-url ${DELIVERY_ARCHIVE_ENDPOINT} s3 cp "$archive_uri" /workspace/tmp/stack-archive.tar --no-progress
  observed_digest="sha256:$(sha256sum /workspace/tmp/stack-archive.tar | cut -d' ' -f1)"
  test "$observed_digest" = "$archive_digest"
  tar -xf /workspace/tmp/stack-archive.tar -C /workspace/stack
  export DELIVERY_STACK_ARCHIVE_DIR=/workspace/stack
fi
cd packages/temporal
bun scripts/jobs/run-delivery-job.ts
`,
  // Linked the image toolchain; ran no test-workspace or stack-archive step.
  String.raw`set -euo pipefail
unset OP_SERVICE_ACCOUNT_TOKEN
mkdir -p /workspace/source /workspace/home /workspace/tmp /workspace/bin /workspace/mise
cp -Rs /opt/mise/. /workspace/mise/
(cd /opt/mise && find installs -mindepth 1 -maxdepth 2 ! -type d -exec cp -PT --remove-destination {} /workspace/mise/{} \;)
export MISE_DATA_DIR=/workspace/mise
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
git init -q /workspace/source
git -C /workspace/source fetch --quiet --depth=1 https://github.com/shepherdjerred/monorepo.git "$DELIVERY_SOURCE_REVISION"
git -C /workspace/source checkout --quiet --detach FETCH_HEAD
test "$(git -C /workspace/source rev-parse HEAD)" = "$DELIVERY_SOURCE_REVISION"
cd /workspace/source
mise trust .mise.toml
MISE_LOCKED=1 mise install --yes bun node gh jq helm argocd awscli opentofu aqua:temporalio/cli github:theseus-rs/postgresql-binaries
tool_paths=$(mise bin-paths bun node gh jq helm argocd awscli opentofu aqua:temporalio/cli github:theseus-rs/postgresql-binaries)
test -n "$tool_paths"
export PATH="$(echo "$tool_paths" | paste -sd:):$PATH"
if [ "$(jq -er '.recipe' <<< "$DELIVERY_JOB_REQUEST")" = worker-images ]; then
  bun install --frozen-lockfile --production --filter=@shepherdjerred/temporal
else
  bun install --frozen-lockfile
  bunx turbo run generate --filter=@shepherdjerred/temporal^...
  bun run --cwd packages/llm-models build:runtime
  bun build packages/toolkit/src/index.ts --compile --external ffmpeg-static --outfile=/workspace/bin/toolkit
  export PATH="/workspace/bin:$PATH"
fi
cd packages/temporal
bun scripts/jobs/run-delivery-job.ts
`,
  // Copied the whole image toolchain and installed every workspace for image provenance.
  `set -euo pipefail
unset OP_SERVICE_ACCOUNT_TOKEN
mkdir -p /workspace/source /workspace/home /workspace/tmp /workspace/bin /workspace/mise
cp -R /opt/mise/. /workspace/mise/
export MISE_DATA_DIR=/workspace/mise
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
git init -q /workspace/source
git -C /workspace/source fetch --quiet --depth=1 https://github.com/shepherdjerred/monorepo.git "$DELIVERY_SOURCE_REVISION"
git -C /workspace/source checkout --quiet --detach FETCH_HEAD
test "$(git -C /workspace/source rev-parse HEAD)" = "$DELIVERY_SOURCE_REVISION"
cd /workspace/source
mise trust .mise.toml
MISE_LOCKED=1 mise install --yes bun node gh jq helm argocd awscli opentofu aqua:temporalio/cli github:theseus-rs/postgresql-binaries
tool_paths=$(mise bin-paths bun node gh jq helm argocd awscli opentofu aqua:temporalio/cli github:theseus-rs/postgresql-binaries)
test -n "$tool_paths"
export PATH="$(echo "$tool_paths" | paste -sd:):$PATH"
bun install --frozen-lockfile
if [ "$(jq -er '.recipe' <<< "$DELIVERY_JOB_REQUEST")" != worker-images ]; then
  bunx turbo run generate --filter=@shepherdjerred/temporal^...
  bun run --cwd packages/llm-models build:runtime
  bun build packages/toolkit/src/index.ts --compile --external ffmpeg-static --outfile=/workspace/bin/toolkit
  export PATH="/workspace/bin:$PATH"
fi
cd packages/temporal
bun scripts/jobs/run-delivery-job.ts
`,
  // Kept every fetched revision's objects in the claim's repository.
  String.raw`set -euo pipefail
unset OP_SERVICE_ACCOUNT_TOKEN
exec 9>/workspace/.lock
flock 9
rm -rf /workspace/tmp /workspace/bin /workspace/buildx
mkdir -p /workspace/source /workspace/home /workspace/tmp /workspace/bin /workspace/mise
cp -Rsf /opt/mise/. /workspace/mise/
(cd /opt/mise && find installs -mindepth 1 -maxdepth 2 ! -type d -exec cp -PT --remove-destination {} /workspace/mise/{} \;)
export MISE_DATA_DIR=/workspace/mise
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
git init -q /workspace/source
git -C /workspace/source fetch --quiet --depth=1 https://github.com/shepherdjerred/monorepo.git "$DELIVERY_SOURCE_REVISION"
git -C /workspace/source checkout --quiet --detach --force FETCH_HEAD
git -C /workspace/source worktree prune
git -C /workspace/source clean -fdxq -e node_modules
test "$(git -C /workspace/source rev-parse HEAD)" = "$DELIVERY_SOURCE_REVISION"
cd /workspace/source
mise trust .mise.toml
MISE_LOCKED=1 mise install --yes bun node gh jq helm argocd awscli opentofu aqua:temporalio/cli github:theseus-rs/postgresql-binaries
tool_paths=$(mise bin-paths bun node gh jq helm argocd awscli opentofu aqua:temporalio/cli github:theseus-rs/postgresql-binaries)
test -n "$tool_paths"
export PATH="$(echo "$tool_paths" | paste -sd:):$PATH"
recipe=$(jq -er '.recipe' <<< "$DELIVERY_JOB_REQUEST")
if [ "$recipe" = worker-images ]; then
  bun install --frozen-lockfile --production --filter=@shepherdjerred/temporal
else
  bun install --frozen-lockfile
  bunx turbo run generate --filter=@shepherdjerred/temporal^...
  bun run --cwd packages/llm-models build:runtime
  bun build packages/toolkit/src/index.ts --compile --external ffmpeg-static --outfile=/workspace/bin/toolkit
  export PATH="/workspace/bin:$PATH"
fi
if [ "$recipe" = test ]; then
  test_workspace=$(jq -er '.input.workspace' <<< "$DELIVERY_JOB_REQUEST")
  bunx turbo run generate --filter="{./$test_workspace}..."
fi
archive_uri=$(jq -r '.input.archive.uri // empty' <<< "$DELIVERY_JOB_REQUEST")
if [ -n "$archive_uri" ]; then
  archive_digest=$(jq -er '.input.archive.digest' <<< "$DELIVERY_JOB_REQUEST")
  mkdir -p /workspace/stack
  AWS_ACCESS_KEY_ID="$DELIVERY_ARCHIVE_READER_ACCESS_KEY_ID" AWS_SECRET_ACCESS_KEY="$DELIVERY_ARCHIVE_READER_SECRET_ACCESS_KEY" AWS_DEFAULT_REGION=us-east-1 AWS_REQUEST_CHECKSUM_CALCULATION=WHEN_REQUIRED AWS_RESPONSE_CHECKSUM_VALIDATION=WHEN_REQUIRED aws --endpoint-url ${DELIVERY_ARCHIVE_ENDPOINT} s3 cp "$archive_uri" /workspace/tmp/stack-archive.tar --no-progress
  observed_digest="sha256:$(sha256sum /workspace/tmp/stack-archive.tar | cut -d' ' -f1)"
  test "$observed_digest" = "$archive_digest"
  tar -xf /workspace/tmp/stack-archive.tar -C /workspace/stack
  export DELIVERY_STACK_ARCHIVE_DIR=/workspace/stack
fi
cd packages/temporal
bun scripts/jobs/run-delivery-job.ts
`,
  // Extracted a stack archive over the previous Job's extracted stack.
  String.raw`set -euo pipefail
unset OP_SERVICE_ACCOUNT_TOKEN
exec 9>/workspace/.lock
flock 9
rm -rf /workspace/tmp /workspace/bin /workspace/buildx
mkdir -p /workspace/source /workspace/home /workspace/tmp /workspace/bin /workspace/mise
cp -Rsf /opt/mise/. /workspace/mise/
(cd /opt/mise && find installs -mindepth 1 -maxdepth 2 ! -type d -exec cp -PT --remove-destination {} /workspace/mise/{} \;)
export MISE_DATA_DIR=/workspace/mise
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
rm -rf /workspace/source/.git
git init -q /workspace/source
git -C /workspace/source fetch --quiet --depth=1 https://github.com/shepherdjerred/monorepo.git "$DELIVERY_SOURCE_REVISION"
git -C /workspace/source checkout --quiet --detach --force FETCH_HEAD
git -C /workspace/source clean -fdxq -e node_modules
test "$(git -C /workspace/source rev-parse HEAD)" = "$DELIVERY_SOURCE_REVISION"
cd /workspace/source
mise trust .mise.toml
MISE_LOCKED=1 mise install --yes bun node gh jq helm argocd awscli opentofu aqua:temporalio/cli github:theseus-rs/postgresql-binaries
tool_paths=$(mise bin-paths bun node gh jq helm argocd awscli opentofu aqua:temporalio/cli github:theseus-rs/postgresql-binaries)
test -n "$tool_paths"
export PATH="$(echo "$tool_paths" | paste -sd:):$PATH"
recipe=$(jq -er '.recipe' <<< "$DELIVERY_JOB_REQUEST")
if [ "$recipe" = worker-images ]; then
  bun install --frozen-lockfile --production --filter=@shepherdjerred/temporal
else
  bun install --frozen-lockfile
  bunx turbo run generate --filter=@shepherdjerred/temporal^...
  bun run --cwd packages/llm-models build:runtime
  bun build packages/toolkit/src/index.ts --compile --external ffmpeg-static --outfile=/workspace/bin/toolkit
  export PATH="/workspace/bin:$PATH"
fi
if [ "$recipe" = test ]; then
  test_workspace=$(jq -er '.input.workspace' <<< "$DELIVERY_JOB_REQUEST")
  bunx turbo run generate --filter="{./$test_workspace}..."
fi
archive_uri=$(jq -r '.input.archive.uri // empty' <<< "$DELIVERY_JOB_REQUEST")
if [ -n "$archive_uri" ]; then
  archive_digest=$(jq -er '.input.archive.digest' <<< "$DELIVERY_JOB_REQUEST")
  mkdir -p /workspace/stack
  AWS_ACCESS_KEY_ID="$DELIVERY_ARCHIVE_READER_ACCESS_KEY_ID" AWS_SECRET_ACCESS_KEY="$DELIVERY_ARCHIVE_READER_SECRET_ACCESS_KEY" AWS_DEFAULT_REGION=us-east-1 AWS_REQUEST_CHECKSUM_CALCULATION=WHEN_REQUIRED AWS_RESPONSE_CHECKSUM_VALIDATION=WHEN_REQUIRED aws --endpoint-url ${DELIVERY_ARCHIVE_ENDPOINT} s3 cp "$archive_uri" /workspace/tmp/stack-archive.tar --no-progress
  observed_digest="sha256:$(sha256sum /workspace/tmp/stack-archive.tar | cut -d' ' -f1)"
  test "$observed_digest" = "$archive_digest"
  tar -xf /workspace/tmp/stack-archive.tar -C /workspace/stack
  export DELIVERY_STACK_ARCHIVE_DIR=/workspace/stack
fi
cd packages/temporal
bun scripts/jobs/run-delivery-job.ts
`,
  // Installed the full tool set, awscli included, for every recipe.
  String.raw`set -euo pipefail
unset OP_SERVICE_ACCOUNT_TOKEN
exec 9>/workspace/.lock
flock 9
rm -rf /workspace/tmp /workspace/bin /workspace/buildx /workspace/stack
mkdir -p /workspace/source /workspace/home /workspace/tmp /workspace/bin /workspace/mise
cp -Rsf /opt/mise/. /workspace/mise/
(cd /opt/mise && find installs -mindepth 1 -maxdepth 2 ! -type d -exec cp -PT --remove-destination {} /workspace/mise/{} \;)
export MISE_DATA_DIR=/workspace/mise
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
rm -rf /workspace/source/.git
git init -q /workspace/source
git -C /workspace/source fetch --quiet --depth=1 https://github.com/shepherdjerred/monorepo.git "$DELIVERY_SOURCE_REVISION"
git -C /workspace/source checkout --quiet --detach --force FETCH_HEAD
git -C /workspace/source clean -fdxq -e node_modules
test "$(git -C /workspace/source rev-parse HEAD)" = "$DELIVERY_SOURCE_REVISION"
cd /workspace/source
mise trust .mise.toml
MISE_LOCKED=1 mise install --yes bun node gh jq helm argocd awscli opentofu aqua:temporalio/cli github:theseus-rs/postgresql-binaries
tool_paths=$(mise bin-paths bun node gh jq helm argocd awscli opentofu aqua:temporalio/cli github:theseus-rs/postgresql-binaries)
test -n "$tool_paths"
export PATH="$(echo "$tool_paths" | paste -sd:):$PATH"
recipe=$(jq -er '.recipe' <<< "$DELIVERY_JOB_REQUEST")
if [ "$recipe" = worker-images ]; then
  bun install --frozen-lockfile --production --filter=@shepherdjerred/temporal
else
  bun install --frozen-lockfile
  bunx turbo run generate --filter=@shepherdjerred/temporal^...
  bun run --cwd packages/llm-models build:runtime
  bun build packages/toolkit/src/index.ts --compile --external ffmpeg-static --outfile=/workspace/bin/toolkit
  export PATH="/workspace/bin:$PATH"
fi
if [ "$recipe" = test ]; then
  test_workspace=$(jq -er '.input.workspace' <<< "$DELIVERY_JOB_REQUEST")
  bunx turbo run generate --filter="{./$test_workspace}..."
fi
archive_uri=$(jq -r '.input.archive.uri // empty' <<< "$DELIVERY_JOB_REQUEST")
if [ -n "$archive_uri" ]; then
  archive_digest=$(jq -er '.input.archive.digest' <<< "$DELIVERY_JOB_REQUEST")
  mkdir -p /workspace/stack
  AWS_ACCESS_KEY_ID="$DELIVERY_ARCHIVE_READER_ACCESS_KEY_ID" AWS_SECRET_ACCESS_KEY="$DELIVERY_ARCHIVE_READER_SECRET_ACCESS_KEY" AWS_DEFAULT_REGION=us-east-1 AWS_REQUEST_CHECKSUM_CALCULATION=WHEN_REQUIRED AWS_RESPONSE_CHECKSUM_VALIDATION=WHEN_REQUIRED aws --endpoint-url ${DELIVERY_ARCHIVE_ENDPOINT} s3 cp "$archive_uri" /workspace/tmp/stack-archive.tar --no-progress
  observed_digest="sha256:$(sha256sum /workspace/tmp/stack-archive.tar | cut -d' ' -f1)"
  test "$observed_digest" = "$archive_digest"
  tar -xf /workspace/tmp/stack-archive.tar -C /workspace/stack
  export DELIVERY_STACK_ARCHIVE_DIR=/workspace/stack
fi
cd packages/temporal
bun scripts/jobs/run-delivery-job.ts
`,
  // Removed the claim's repository and fetched the whole tree for every Job.
  String.raw`set -euo pipefail
unset OP_SERVICE_ACCOUNT_TOKEN
exec 9>/workspace/.lock
flock 9
rm -rf /workspace/tmp /workspace/bin /workspace/buildx /workspace/stack
mkdir -p /workspace/source /workspace/home /workspace/tmp /workspace/bin /workspace/mise
cp -Rsf /opt/mise/. /workspace/mise/
(cd /opt/mise && find installs -mindepth 1 -maxdepth 2 ! -type d -exec cp -PT --remove-destination {} /workspace/mise/{} \;)
export MISE_DATA_DIR=/workspace/mise
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
rm -rf /workspace/source/.git
git init -q /workspace/source
git -C /workspace/source fetch --quiet --depth=1 https://github.com/shepherdjerred/monorepo.git "$DELIVERY_SOURCE_REVISION"
git -C /workspace/source checkout --quiet --detach --force FETCH_HEAD
git -C /workspace/source clean -fdxq -e node_modules
test "$(git -C /workspace/source rev-parse HEAD)" = "$DELIVERY_SOURCE_REVISION"
cd /workspace/source
mise trust .mise.toml
MISE_LOCKED=1 mise install --yes jq
jq_paths=$(mise bin-paths jq)
test -n "$jq_paths"
export PATH="$(echo "$jq_paths" | paste -sd:):$PATH"
recipe=$(jq -er '.recipe' <<< "$DELIVERY_JOB_REQUEST")
archive_uri=$(jq -r '.input.archive.uri // empty' <<< "$DELIVERY_JOB_REQUEST")
if [ "$recipe" = worker-images ]; then
  tools="bun node jq helm"
else
  tools="bun node gh jq helm argocd opentofu aqua:temporalio/cli github:theseus-rs/postgresql-binaries"
fi
if [ -n "$archive_uri" ] || [ "$recipe" = tofu-plan ] || [ "$recipe" = tofu-apply ]; then
  tools="$tools awscli"
fi
MISE_LOCKED=1 mise install --yes $tools
tool_paths=$(mise bin-paths $tools)
test -n "$tool_paths"
export PATH="$(echo "$tool_paths" | paste -sd:):$PATH"
if [ "$recipe" = worker-images ]; then
  bun install --frozen-lockfile --production --filter=@shepherdjerred/temporal
else
  bun install --frozen-lockfile
  bunx turbo run generate --filter=@shepherdjerred/temporal^...
  bun run --cwd packages/llm-models build:runtime
  bun build packages/toolkit/src/index.ts --compile --external ffmpeg-static --outfile=/workspace/bin/toolkit
  export PATH="/workspace/bin:$PATH"
fi
if [ "$recipe" = test ]; then
  test_workspace=$(jq -er '.input.workspace' <<< "$DELIVERY_JOB_REQUEST")
  bunx turbo run generate --filter="{./$test_workspace}..."
fi
if [ -n "$archive_uri" ]; then
  archive_digest=$(jq -er '.input.archive.digest' <<< "$DELIVERY_JOB_REQUEST")
  mkdir -p /workspace/stack
  AWS_ACCESS_KEY_ID="$DELIVERY_ARCHIVE_READER_ACCESS_KEY_ID" AWS_SECRET_ACCESS_KEY="$DELIVERY_ARCHIVE_READER_SECRET_ACCESS_KEY" AWS_DEFAULT_REGION=us-east-1 AWS_REQUEST_CHECKSUM_CALCULATION=WHEN_REQUIRED AWS_RESPONSE_CHECKSUM_VALIDATION=WHEN_REQUIRED aws --endpoint-url https://seaweedfs-s3.tailnet-1a49.ts.net s3 cp "$archive_uri" /workspace/tmp/stack-archive.tar --no-progress
  observed_digest="sha256:$(sha256sum /workspace/tmp/stack-archive.tar | cut -d' ' -f1)"
  test "$observed_digest" = "$archive_digest"
  tar -xf /workspace/tmp/stack-archive.tar -C /workspace/stack
  export DELIVERY_STACK_ARCHIVE_DIR=/workspace/stack
fi
cd packages/temporal
bun scripts/jobs/run-delivery-job.ts
`,
  // Kept the source and install cache, but mirrored image tools into the PVC.
  String.raw`set -euo pipefail
unset OP_SERVICE_ACCOUNT_TOKEN
exec 9>/workspace/.lock
flock 9
rm -rf /workspace/tmp /workspace/bin /workspace/buildx /workspace/stack
mkdir -p /workspace/source /workspace/home /workspace/tmp /workspace/bin /workspace/mise /workspace/git/objects/pack
cp -Rsf /opt/mise/. /workspace/mise/
(cd /opt/mise && find installs -mindepth 1 -maxdepth 2 ! -type d -exec cp -PT --remove-destination {} /workspace/mise/{} \;)
export MISE_DATA_DIR=/workspace/mise
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
previous=
[ ! -f /workspace/git/refs/heads/delivery-checkout ] || previous=$(cat /workspace/git/refs/heads/delivery-checkout)
find /workspace/git -mindepth 1 -maxdepth 1 ! -name objects ! -name shallow -exec rm -rf {} +
rm -rf /workspace/git/objects/info
find /workspace/git/objects/pack -type f ! -name 'pack-*.idx' ! -name 'pack-*.pack' -delete
for pack in /workspace/git/objects/pack/pack-*.pack; do [ -e "$(dirname "$pack")/$(basename "$pack" .pack).idx" ] || rm -f "$pack"; done
git init -q --bare --initial-branch=delivery-checkout /workspace/git
if [ -n "$previous" ] && ! { [[ $previous =~ ^[0-9a-f]{40}$ ]] && git --git-dir=/workspace/git update-ref refs/heads/delivery-checkout "$previous" && git --git-dir=/workspace/git fsck --full --no-dangling --no-progress; }; then
  echo '{"kind":"delivery-stage-workspace","event":"git-store-reset","detail":"the kept Git object store failed verification; this Job fetches a fresh one"}' >&2
  previous=
fi
if [ -z "$previous" ]; then
  rm -rf /workspace/git
  git init -q --bare --initial-branch=delivery-checkout /workspace/git
fi
git --git-dir=/workspace/git fetch --quiet --no-tags --no-auto-maintenance --depth=1 https://github.com/shepherdjerred/monorepo.git "$DELIVERY_SOURCE_REVISION"
git --git-dir=/workspace/git update-ref refs/heads/delivery-checkout "$DELIVERY_SOURCE_REVISION"
installed=
[ ! -f /workspace/source/.git/delivery-install-complete ] || installed=1
rm -rf /workspace/source/.git
git init -q /workspace/source
[ -z "$installed" ] || touch /workspace/source/.git/delivery-install-complete
git -C /workspace/source config core.attributesFile /dev/null
echo /workspace/git/objects >/workspace/source/.git/objects/info/alternates
[ ! -f /workspace/git/shallow ] || cp /workspace/git/shallow /workspace/source/.git/shallow
git -C /workspace/source update-ref --no-deref HEAD "$DELIVERY_SOURCE_REVISION"
git -C /workspace/source read-tree HEAD
mkdir -p /workspace/source/.git/info
echo '* -text -filter -ident -working-tree-encoding' >/workspace/source/.git/info/attributes
git -C /workspace/source update-index -q --refresh
rm /workspace/source/.git/info/attributes
if [ -n "$installed" ]; then
  git -C /workspace/source clean -ffdxq -e node_modules
else
  [ ! -e /workspace/source/node_modules ] || echo '{"kind":"delivery-stage-workspace","event":"install-reset","checkout":"source","detail":"node_modules has no completed install; this Job removes it and installs from scratch"}' >&2
  git -C /workspace/source clean -ffdxq
fi
find /workspace/source -mindepth 1 \( -path /workspace/source/.git -o -name node_modules \) -prune -o -name .git -prune -exec rm -rf {} +
git -C /workspace/source reset -q --hard
test "$(git -C /workspace/source rev-parse HEAD)" = "$DELIVERY_SOURCE_REVISION"
test -z "$(git -C /workspace/source status --porcelain=v1 --untracked-files=no)"
if [ "$(find /workspace/git/objects/pack -name 'pack-*.pack' | wc -l)" -gt 8 ]; then
  git --git-dir=/workspace/git -c repack.writeBitmaps=false repack -a -d -q
fi
git --git-dir=/workspace/git prune --expire=now
cd /workspace/source
mise trust .mise.toml
MISE_LOCKED=1 mise install --yes jq
jq_paths=$(mise bin-paths jq)
test -n "$jq_paths"
export PATH="$(echo "$jq_paths" | paste -sd:):$PATH"
recipe=$(jq -er '.recipe' <<< "$DELIVERY_JOB_REQUEST")
archive_uri=$(jq -r '.input.archive.uri // empty' <<< "$DELIVERY_JOB_REQUEST")
if [ "$recipe" = worker-images ]; then
  tools="bun node jq helm"
else
  tools="bun node gh jq helm argocd opentofu aqua:temporalio/cli github:theseus-rs/postgresql-binaries"
fi
if [ -n "$archive_uri" ] || [ "$recipe" = tofu-plan ] || [ "$recipe" = tofu-apply ]; then
  tools="$tools awscli"
fi
MISE_LOCKED=1 mise install --yes $tools
tool_paths=$(mise bin-paths $tools)
test -n "$tool_paths"
export PATH="$(echo "$tool_paths" | paste -sd:):$PATH"
rm -f .git/delivery-install-complete
if [ "$recipe" = worker-images ]; then
  bun install --frozen-lockfile --production --filter=@shepherdjerred/temporal
  touch .git/delivery-install-complete
else
  bun install --frozen-lockfile
  touch .git/delivery-install-complete
  prepared_key=$(printf '%s\n' "$DELIVERY_SOURCE_REVISION" "$(jq -er '.runnerImage' <<< "$DELIVERY_JOB_REQUEST")" "$BASH_EXECUTION_STRING" | sha256sum | cut -d' ' -f1)
  if [ "$recipe" != test ] && bun packages/temporal/scripts/jobs/prepared-outputs.ts restore "$prepared_key"; then
    if [ -n "$(git status --porcelain=v1 --untracked-files=no)" ]; then
      rm -rf /workspace/prepared
      echo '{"kind":"delivery-stage-workspace","event":"prepared-outputs-reset","detail":"restored prepared outputs changed tracked files; the kept outputs are discarded and this Job fails"}' >&2
      exit 1
    fi
  else
    rm -rf /workspace/prepared
    bunx turbo run generate --filter=@shepherdjerred/temporal^...
    bun run --cwd packages/llm-models build:runtime
    bun build packages/toolkit/src/index.ts --compile --external ffmpeg-static --outfile=/workspace/bin/toolkit
    [ "$recipe" = test ] || bun packages/temporal/scripts/jobs/prepared-outputs.ts keep "$prepared_key" || echo "Delivery stage workspace: prepared outputs were not kept" >&2
  fi
  export PATH="/workspace/bin:$PATH"
fi
if [ "$recipe" = test ]; then
  test_workspace=$(jq -er '.input.workspace' <<< "$DELIVERY_JOB_REQUEST")
  bunx turbo run generate --filter="{./$test_workspace}..."
fi
if [ -n "$archive_uri" ]; then
  archive_digest=$(jq -er '.input.archive.digest' <<< "$DELIVERY_JOB_REQUEST")
  mkdir -p /workspace/stack
  AWS_ACCESS_KEY_ID="$DELIVERY_ARCHIVE_READER_ACCESS_KEY_ID" AWS_SECRET_ACCESS_KEY="$DELIVERY_ARCHIVE_READER_SECRET_ACCESS_KEY" AWS_DEFAULT_REGION=us-east-1 AWS_REQUEST_CHECKSUM_CALCULATION=WHEN_REQUIRED AWS_RESPONSE_CHECKSUM_VALIDATION=WHEN_REQUIRED aws --endpoint-url ${DELIVERY_ARCHIVE_ENDPOINT} s3 cp "$archive_uri" /workspace/tmp/stack-archive.tar --no-progress
  observed_digest="sha256:$(sha256sum /workspace/tmp/stack-archive.tar | cut -d' ' -f1)"
  test "$observed_digest" = "$archive_digest"
  tar -xf /workspace/tmp/stack-archive.tar -C /workspace/stack
  export DELIVERY_STACK_ARCHIVE_DIR=/workspace/stack
fi
cd packages/temporal
bun scripts/jobs/run-delivery-job.ts
`,
];
