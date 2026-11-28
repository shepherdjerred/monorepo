type ImageTargetRegistration = {
  readonly owner: string;
};

// Build ownership lives here; registry visibility lives in image-registry.json.
export const IMAGE_TARGET_REGISTRY: Readonly<
  Record<string, ImageTargetRegistration>
> = {
  "alert-dashboard": {
    owner: "@shepherdjerred/alert-dashboard",
  },
  tracker: {
    owner: "@shepherdjerred/tracker",
  },
  delivery: { owner: "@shepherdjerred/delivery" },
  golink: { owner: "@shepherdjerred/golink" },
  media: { owner: "@shepherdjerred/media" },
  "tasknotes-server": { owner: "tasknotes-server" },
  "starlight-karma-bot": {
    owner: "starlight-karma-bot",
  },
  streambot: { owner: "@shepherdjerred/streambot" },
  "temporal-worker": {
    owner: "@shepherdjerred/temporal",
  },
  "scout-for-lol": {
    owner: "@scout-for-lol/backend",
  },
  arcade: { owner: "@arcade/backend" },
  "storm-brain": {
    owner: "@shepherdjerred/storm-brain",
  },
  "storm-forum": {
    owner: "@shepherdjerred/storm-forum",
  },
  "woodpecker-config-extension": {
    owner: "@shepherdjerred/woodpecker-config-extension",
  },
  flags: { owner: "@shepherdjerred/flags" },
  "storm-stats": { owner: "@shepherdjerred/storm-stats" },
  mail: { owner: "@shepherdjerred/mail" },
  feeds: { owner: "@shepherdjerred/feeds" },
  charts: { owner: "@shepherdjerred/charts" },
  "ci-cache": { owner: "@shepherdjerred/ci-cache" },
  errors: { owner: "@shepherdjerred/errors" },
  artifacts: { owner: "@shepherdjerred/artifacts" },
  experiments: { owner: "@shepherdjerred/experiments" },
  analytics: { owner: "@shepherdjerred/analytics" },
  "test-engine": { owner: "@shepherdjerred/test-engine" },
  agents: { owner: "@shepherdjerred/agents" },
} as const satisfies Readonly<Record<string, ImageTargetRegistration>>;

export const IMAGE_TARGET_OWNERS: Readonly<Record<string, string>> =
  Object.fromEntries(
    Object.entries(IMAGE_TARGET_REGISTRY).map(([target, registration]) => [
      target,
      registration.owner,
    ]),
  );

export const APPLICATION_IMAGE_TARGETS =
  Object.keys(IMAGE_TARGET_OWNERS).sort();

export const INFRASTRUCTURE_IMAGE_TARGETS: readonly string[] = [
  // The patched BuildKit daemon (packages/homelab/images/buildkitd).
  "buildkitd",
  "caddy-s3proxy",
  // A self-contained Rust service; it has no Bun install closure.
  "glitter-boys-launcher",
  "redlib",
  "the-storm-server",
  "velero-plugin",
  "zfs-driver",
];

export const ALL_IMAGE_TARGETS = [...APPLICATION_IMAGE_TARGETS, "infra"].sort();
