// These paths rebuild everything: they shape every image's bake, or they
// decide which images are selected and how a rebuilt candidate is classified.
// A correction to selection or classification must reconcile every target
// once: a previously omitted content change can already be inside the
// last-green base, so testing the new logic alone cannot repair that drift.
//
// Content-aware inputs are handled separately: bun.lock uses closure
// fingerprints; patches select their dependency's images; root and scripts
// manifests select by their changed keys. Any parse surprise selects all.
//
// Publication plumbing is deliberately absent: registry credentials, BuildKit
// and Docker Hub environment, digest handoffs, retention, access checks, and
// service ownership (packages/ops-model/services.json). None of it shapes an
// image's bytes, and Delivery keeps the original of any rebuilt image whose
// content did not change, so a forced rebuild cannot produce a new artifact.
// An image whose current owner holds no artifact is built regardless
// (includeMissingQualifiedImages). services.json still selects the images
// whose Dockerfiles copy it, through their ops-model closure.
export const GLOBAL_IMAGE_INPUTS = [
  // Bake defines the Dockerfile, context, arguments, cache, and output tags
  // for every application and infrastructure image.
  "docker-bake.json",
  "ci/scripts/images/bake/config.ts",
  // The push bake invocation, its build arguments and target expansion, and
  // the content-unchanged classification that discards rebuilt candidates.
  "ci/scripts/images/bake-images.ts",
  "ci/scripts/images/bake/inspect-candidates.ts",
  "ci/scripts/images/prune-unaffected-targets.ts",
  "ci/scripts/images/smoke/candidate.ts",
  "ci/scripts/images/smoke/image-runtime-change.ts",
  "ci/scripts/images/smoke/application-image-smoke.ts",
  "scripts/lib/json.ts",
  "packages/ops-model/src/images/image-targets.ts",
  "packages/ops-model/src/image-targets.json",
  "ci/scripts/images/production-bake-environment.ts",
  "ci/scripts/migration-core.ts",
  // The push lane's bake invocation.
  "packages/woodpecker-config-extension/src/pipeline/lanes/artifacts.ts",
  // Selection itself, including the image base and the retained originals
  // that classification compares against.
  "ci/scripts/images/image-targets.ts",
  "ci/scripts/images/live-version-catalog.ts",
  "ci/scripts/selectors/select-image-targets.ts",
  "ci/scripts/selectors/select-image-targets-inputs.ts",
  "ci/scripts/selectors/ensure-ancestor.ts",
  "packages/ops-model/src/images/image-selection-lockfile.ts",
  "ci/scripts/selectors/select-image-targets-manifests.ts",
  "ci/scripts/selectors/select-image-targets-pins.ts",
  "ci/scripts/selectors/select-image-targets-workspaces.ts",
];

/**
 * The dated apt archive. Dockerfiles that install OS packages mount it, and
 * select-image-targets-dockerfiles.test.ts fails if an image that mounts it is
 * neither below nor listing it in its own TARGET_PATH_PREFIXES entry.
 */
export const APT_SNAPSHOT = "ci/scripts/apt-snapshot.sh";

export const MISE_LOCK_TOOL_INPUTS = [
  ".mise.toml",
  "mise.lock",
  "ci/scripts/images/tools/fetch-mise-locked-tool.ts",
] as const;

/** Images whose only input outside their workspace closure is apt's archive. */
export const APT_SNAPSHOT_PREFIXES: Readonly<
  Record<string, readonly string[]>
> = {
  ...Object.fromEntries(
    [
      "agents",
      "browser",
      "feeds",
      "mail",
      "storm-forum",
      "streambot",
      "woodpecker-config-extension",
    ].map((target) => [target, [APT_SNAPSHOT]]),
  ),
  media: [APT_SNAPSHOT, ...MISE_LOCK_TOOL_INPUTS],
};

// These files shape every application solve. Application-only harness and
// bin-link files stay separate from GLOBAL_IMAGE_INPUTS so editing them does
// not rebuild infra; root workspace inputs that the-storm-server's
// _storm-livemap-ui stage also reads are additionally listed under infra below.
export const SHARED_APPLICATION_IMAGE_INPUTS = [
  "ci/application-image-smoke.Dockerfile",
  "ci/scripts/images/application-image-runtime.ts",
  "ci/scripts/images/smoke-app-in-image.ts",
  // Every application Dockerfile projects its install closure (manifests,
  // bun.lock and patches) and completes its production tree with these.
  "ci/scripts/images/complete-bin-links.ts",
  "ci/scripts/images/workspace-manifests.ts",
  "ci/scripts/images/install-projection/install-projection.ts",
  ".dockerignore",
  "bunfig.toml",
  "tsconfig.base.json",
];

/** Extra path prefixes outside the workspace closure that rebuild infra images. */
export const INFRA_IMAGE_INPUTS = [
  APT_SNAPSHOT,
  "packages/homelab/src/domain-registry.json",
  "packages/homelab/src/domain-registry.ts",
  "packages/homelab/images/",
  "packages/homelab/src/cdk8s/patches/",
  "packages/homelab/scripts/smoke-images.ts",
  "packages/homelab/src/cdk8s/scripts/generate-caddyfile.ts",
  "packages/homelab/src/cdk8s/src/misc/common.ts",
  "packages/homelab/src/cdk8s/src/misc/s3-static-site.ts",
  "packages/homelab/src/cdk8s/src/misc/static-site-headers.ts",
  "packages/homelab/src/cdk8s/src/resources/s3-static-sites/sites.ts",
  // The site table's hostnames and buckets.
  "packages/homelab/src/platform-model.json",
  "packages/homelab/src/platform-model-fields.ts",
  "packages/homelab/src/platform-model.ts",
  // the-storm-server's Dockerfile copies the plugin sources, server
  // bundle, and player settings contract from packages/the-storm.
  "packages/the-storm/plugin/",
  "packages/the-storm/server/",
  "packages/the-storm/contracts/player-settings.json",
  "packages/the-storm/public-status.json",
  // Named contexts read by plugin compilation and _storm-livemap-ui.
  "packages/feature-flags/src/managed-flag-inventory.json",
  "packages/mc-harness/src/protocol/evidence-contract.json",
  "packages/storm-brain/contracts/content-moderation.json",
  "packages/storm-livemap/",
  "packages/bugsink-config/",
  "packages/storm-theme/",
  "packages/loaded/",
  // _storm-livemap-ui builds from the root Bun workspace context.
  "ci/scripts/images/workspace-manifests.ts",
  "ci/scripts/images/install-projection/install-projection.ts",
  ".dockerignore",
  "bunfig.toml",
  "tsconfig.base.json",
  // glitter-boys-launcher's context is its package; the image compiles the
  // Cargo workspace there.
  "packages/glitter-boys-launcher/.dockerignore",
  "packages/glitter-boys-launcher/Cargo.lock",
  "packages/glitter-boys-launcher/Cargo.toml",
  "packages/glitter-boys-launcher/Dockerfile",
  "packages/glitter-boys-launcher/crates/",
  // launcher-core, which the service links, compiles these in with
  // include_str!.
  "packages/glitter-boys-launcher/catalog.json",
  "packages/glitter-boys-launcher/prerequisites.json",
  "packages/glitter-boys-launcher/release-profile.json",
  // Shared non-TS first-party Errors SDKs read by glitter-boys-launcher and velero-plugin.
  "packages/errors-rust/",
  "packages/errors-go/",
];
