export type WorkloadClass =
  | "console"
  | "hosted-web"
  | "hosted-worker"
  | "static-site"
  | "native-app"
  | "library";

export type CapabilityMatrixEntry = {
  readonly workspace: string;
  readonly workloadClass: WorkloadClass;
  /** Optional CDK8s resource directory/file(s) relative to `packages/homelab/src/cdk8s/src/`. */
  readonly cdk8sSource?: string | readonly string[];
  /** Optional Flags deployment prefix (`<catalog>/prod`, `<catalog>/beta`, etc.). */
  readonly flagCatalog?: string;
  /** The workspace whose process runs this one's code, if not its own. */
  readonly runsIn?: string;
};

function library(workspace: string): CapabilityMatrixEntry {
  return { workspace, workloadClass: "library" };
}

/** Whether the workspace runs as a service or worker, so it can send traces. */
export function isHosted({ workloadClass }: CapabilityMatrixEntry): boolean {
  return (
    workloadClass === "console" ||
    workloadClass === "hosted-web" ||
    workloadClass === "hosted-worker"
  );
}

/**
 * Authoritative classification of every workspace in root `package.json`.
 * Adding a new workspace requires classifying it here so all 8 convention gates
 * know which capabilities apply from day one.
 */
export const CAPABILITY_MATRIX: readonly CapabilityMatrixEntry[] = [
  // Operator Consoles (15)
  {
    workspace: "packages/agents",
    workloadClass: "hosted-web",
    cdk8sSource: "resources/agents",
  },
  {
    workspace: "packages/alert-dashboard",
    workloadClass: "console",
    cdk8sSource: "resources/alert-dashboard",
    flagCatalog: "alert-dashboard",
  },
  {
    workspace: "packages/analytics",
    workloadClass: "console",
    cdk8sSource: "resources/analytics",
    flagCatalog: "analytics",
  },
  {
    workspace: "packages/antispam",
    workloadClass: "console",
    cdk8sSource: "resources/antispam",
    flagCatalog: "antispam",
  },
  {
    workspace: "packages/artifacts",
    workloadClass: "console",
    cdk8sSource: "resources/artifacts",
    flagCatalog: "artifacts",
  },
  {
    workspace: "packages/charts",
    workloadClass: "console",
    cdk8sSource: "resources/charts",
  },
  {
    workspace: "packages/ci-cache",
    workloadClass: "console",
    cdk8sSource: "resources/ci-cache",
  },
  {
    workspace: "packages/delivery",
    workloadClass: "console",
    cdk8sSource: ["cdk8s-charts/platform/delivery.ts", "resources/delivery"],
    flagCatalog: "delivery",
  },
  {
    workspace: "packages/errors",
    workloadClass: "console",
    cdk8sSource: "resources/errors",
    flagCatalog: "errors",
  },
  {
    workspace: "packages/experiments",
    workloadClass: "console",
    cdk8sSource: "resources/experiments",
    flagCatalog: "experiments",
  },
  {
    workspace: "packages/feeds",
    workloadClass: "console",
    cdk8sSource: "resources/feeds",
    flagCatalog: "feeds",
  },
  {
    workspace: "packages/flags",
    workloadClass: "console",
    cdk8sSource: "resources/flags",
  },
  {
    workspace: "packages/golink",
    workloadClass: "console",
    cdk8sSource: "resources/golink",
    flagCatalog: "golink",
  },
  {
    workspace: "packages/mail",
    workloadClass: "console",
    cdk8sSource: "resources/mail",
    flagCatalog: "mail",
  },
  {
    workspace: "packages/test-engine",
    workloadClass: "console",
    cdk8sSource: "resources/test-engine",
    flagCatalog: "test-engine",
  },
  {
    workspace: "packages/tracker",
    workloadClass: "console",
    cdk8sSource: "resources/tracker",
    flagCatalog: "tracker",
  },

  // Hosted Web Services (public & personal first-party apps)
  {
    workspace: "packages/arcade/packages/backend",
    workloadClass: "hosted-web",
    cdk8sSource: "resources/arcade.ts",
    flagCatalog: "arcade",
  },
  {
    workspace: "packages/browser",
    workloadClass: "hosted-web",
    cdk8sSource: "resources/browser",
    flagCatalog: "browser",
  },
  {
    workspace: "packages/finance",
    workloadClass: "hosted-web",
    cdk8sSource: "resources/finance",
    flagCatalog: "finance",
  },
  {
    workspace: "packages/glitter-boys-launcher",
    workloadClass: "hosted-web",
    cdk8sSource: "cdk8s-charts/glitter-boys-launcher.ts",
  },
  {
    workspace: "packages/llm-gateway",
    workloadClass: "hosted-web",
    cdk8sSource: "resources/llm-gateway",
  },
  {
    workspace: "packages/mailbox",
    workloadClass: "hosted-web",
    cdk8sSource: "resources/mailbox",
    flagCatalog: "mailbox",
  },
  {
    workspace: "packages/media",
    workloadClass: "hosted-web",
    cdk8sSource: "resources/media/application",
    flagCatalog: "media",
  },
  {
    workspace: "packages/orange",
    workloadClass: "hosted-web",
    cdk8sSource: "resources/orange",
    flagCatalog: "orange",
  },
  {
    workspace: "packages/scout-for-lol/packages/backend",
    workloadClass: "hosted-web",
    cdk8sSource: ["resources/scout", "cdk8s-charts/scout.ts"],
    flagCatalog: "scout",
  },
  {
    workspace: "packages/storm-account",
    workloadClass: "hosted-web",
    cdk8sSource: "resources/storm-account",
    flagCatalog: "storm",
  },
  {
    workspace: "packages/storm-brain",
    workloadClass: "hosted-web",
    cdk8sSource: "resources/storm-brain",
    flagCatalog: "storm",
  },
  {
    workspace: "packages/storm-forum",
    workloadClass: "hosted-web",
    cdk8sSource: "resources/storm-forum",
    flagCatalog: "storm",
  },
  {
    workspace: "packages/storm-livemap",
    workloadClass: "hosted-web",
    cdk8sSource: "resources/argo-applications/games/minecraft-tsmc.ts",
  },
  {
    workspace: "packages/storm-stats",
    workloadClass: "hosted-web",
    cdk8sSource: "resources/storm-stats",
    flagCatalog: "storm",
  },
  {
    workspace: "packages/streambot",
    workloadClass: "hosted-web",
    cdk8sSource: "resources/streambot",
    flagCatalog: "streambot",
  },
  {
    workspace: "packages/support",
    workloadClass: "console",
    cdk8sSource: "resources/support",
    flagCatalog: "support",
  },
  {
    workspace: "packages/tasknotes-server",
    workloadClass: "hosted-web",
    cdk8sSource: "resources/tasknotes",
    flagCatalog: "tasknotes",
  },
  {
    workspace: "packages/woodpecker-config-extension",
    workloadClass: "hosted-web",
    cdk8sSource: "resources/woodpecker",
    flagCatalog: "woodpecker",
  },

  // Hosted Workers & Game Servers
  {
    workspace: "packages/discord-plays-mario-kart/packages/backend",
    workloadClass: "hosted-worker",
    runsIn: "packages/arcade/packages/backend",
  },
  {
    workspace: "packages/discord-plays-pokemon/packages/backend",
    workloadClass: "hosted-worker",
    runsIn: "packages/arcade/packages/backend",
  },
  {
    workspace: "packages/starlight-karma-bot",
    workloadClass: "hosted-worker",
    cdk8sSource: "resources/starlight-karma-bot",
    flagCatalog: "starlight-karma-bot",
  },
  {
    workspace: "packages/temporal",
    workloadClass: "hosted-worker",
    cdk8sSource: "resources/temporal",
    flagCatalog: "temporal",
  },
  {
    workspace: "packages/the-storm",
    workloadClass: "hosted-worker",
    cdk8sSource: "resources/argo-applications/games/minecraft-tsmc.ts",
    flagCatalog: "the-storm",
  },

  // Static Sites & Client Bundles
  {
    workspace: "packages/arcade/packages/frontend",
    workloadClass: "static-site",
  },
  { workspace: "packages/better-skill-capped", workloadClass: "static-site" },
  { workspace: "packages/cross-compilers-site", workloadClass: "static-site" },
  { workspace: "packages/discord-plays-web", workloadClass: "static-site" },
  { workspace: "packages/docs/wiki", workloadClass: "static-site" },
  { workspace: "packages/glitter-boys", workloadClass: "static-site" },
  { workspace: "packages/landing-pages", workloadClass: "static-site" },
  {
    workspace: "packages/pr-fleet-controller/packages/web",
    workloadClass: "static-site",
  },
  { workspace: "packages/resume", workloadClass: "static-site" },
  {
    workspace: "packages/scout-for-lol/packages/app",
    workloadClass: "static-site",
  },
  {
    workspace: "packages/scout-for-lol/packages/design-system",
    workloadClass: "static-site",
  },
  {
    workspace: "packages/scout-for-lol/packages/docs-site",
    workloadClass: "static-site",
  },
  {
    workspace: "packages/scout-for-lol/packages/frontend",
    workloadClass: "static-site",
  },
  { workspace: "packages/iris-web", workloadClass: "static-site" },
  { workspace: "packages/sjer.red", workloadClass: "static-site" },
  { workspace: "packages/statically-typed", workloadClass: "static-site" },
  { workspace: "packages/stocks-sjer-red", workloadClass: "static-site" },
  { workspace: "packages/tasknotes-web", workloadClass: "static-site" },
  { workspace: "packages/ts-mc-docs", workloadClass: "static-site" },
  { workspace: "packages/webring", workloadClass: "static-site" },

  // Native Apps, Local Agents & CLIs
  { workspace: "packages/browser-feedback", workloadClass: "native-app" },
  { workspace: "packages/cooklang-for-obsidian", workloadClass: "native-app" },
  { workspace: "packages/cooklang-rich-preview", workloadClass: "native-app" },
  { workspace: "packages/dotfiles", workloadClass: "native-app" },
  { workspace: "packages/dotfiles-windows", workloadClass: "native-app" },
  { workspace: "packages/hkctl", workloadClass: "native-app" },
  { workspace: "packages/iris-daemon", workloadClass: "native-app" },
  { workspace: "packages/iris-ios", workloadClass: "native-app" },
  { workspace: "packages/macos-machine-vitals", workloadClass: "native-app" },
  { workspace: "packages/pr-fleet-controller", workloadClass: "native-app" },
  {
    workspace: "packages/scout-for-lol/packages/desktop",
    workloadClass: "native-app",
  },
  { workspace: "packages/tasknotes-macos", workloadClass: "native-app" },
  { workspace: "packages/tasknotes-windows", workloadClass: "native-app" },
  { workspace: "packages/tasks-for-obsidian", workloadClass: "native-app" },
  { workspace: "packages/toolkit", workloadClass: "native-app" },

  // Libraries, IaC, Tooling & Meta-Packages
  { workspace: "packages/agent-identity", workloadClass: "library" },
  { workspace: "packages/analytics-client", workloadClass: "library" },
  { workspace: "packages/arcade", workloadClass: "library" },
  { workspace: "packages/arcade/packages/common", workloadClass: "library" },
  { workspace: "packages/architecture", workloadClass: "library" },
  { workspace: "packages/astro-opengraph-images", workloadClass: "library" },
  {
    workspace: "packages/better-skill-capped-manifest",
    workloadClass: "library",
  },
  { workspace: "packages/errors-config", workloadClass: "library" },
  { workspace: "packages/code-review", workloadClass: "library" },
  { workspace: "packages/config", workloadClass: "library" },
  { workspace: "packages/console-audit", workloadClass: "library" },
  { workspace: "packages/console-client", workloadClass: "library" },
  { workspace: "packages/console-server", workloadClass: "library" },
  { workspace: "packages/console-ui", workloadClass: "library" },
  { workspace: "packages/discord-plays-core", workloadClass: "library" },
  { workspace: "packages/discord-plays-mario-kart", workloadClass: "library" },
  library("packages/discord-plays-mario-kart/packages/common"),
  { workspace: "packages/discord-plays-pokemon", workloadClass: "library" },
  library("packages/discord-plays-pokemon/packages/common"),
  { workspace: "packages/discord-stream-lifecycle", workloadClass: "library" },
  { workspace: "packages/discord-user-gateway", workloadClass: "library" },
  { workspace: "packages/discord-video-stream", workloadClass: "library" },
  { workspace: "packages/errors-go", workloadClass: "library" },
  { workspace: "packages/errors-rust", workloadClass: "library" },
  { workspace: "packages/errors-swift", workloadClass: "library" },
  { workspace: "packages/facet-protocol", workloadClass: "library" },
  { workspace: "packages/feature-flags", workloadClass: "library" },
  { workspace: "packages/glitter", workloadClass: "library" },
  { workspace: "packages/glitter-context", workloadClass: "library" },
  { workspace: "packages/home-assistant", workloadClass: "library" },
  { workspace: "packages/iris-protocol", workloadClass: "library" },
  { workspace: "packages/iris-ui", workloadClass: "library" },
  { workspace: "packages/homelab", workloadClass: "library" },
  { workspace: "packages/homelab-cdktn", workloadClass: "library" },
  library("packages/homelab/images/caddy-s3proxy/plugin"),
  { workspace: "packages/homelab/src/cdk8s", workloadClass: "library" },
  { workspace: "packages/homelab/src/helm-types", workloadClass: "library" },
  library("packages/homelab/src/talos/seccomp"),
  { workspace: "packages/incidents", workloadClass: "library" },
  { workspace: "packages/leetcode", workloadClass: "library" },
  { workspace: "packages/llm-models", workloadClass: "library" },
  { workspace: "packages/llm-observability", workloadClass: "library" },
  { workspace: "packages/llm-policy", workloadClass: "library" },
  { workspace: "packages/llm-runtime", workloadClass: "library" },
  { workspace: "packages/loaded", workloadClass: "library" },
  { workspace: "packages/macos-cross-compiler", workloadClass: "library" },
  { workspace: "packages/mc-build", workloadClass: "library" },
  { workspace: "packages/mc-harness", workloadClass: "library" },
  { workspace: "packages/merge", workloadClass: "library" },
  { workspace: "packages/native-release", workloadClass: "library" },
  { workspace: "packages/ops-clients", workloadClass: "library" },
  { workspace: "packages/ops-model", workloadClass: "library" },
  { workspace: "packages/otel-rust", workloadClass: "library" },
  { workspace: "packages/otel-ts", workloadClass: "library" },
  { workspace: "packages/oxlint-config", workloadClass: "library" },
  { workspace: "packages/prisma-migrator", workloadClass: "library" },
  { workspace: "packages/release-tools", workloadClass: "library" },
  { workspace: "packages/s3-signed-request", workloadClass: "library" },
  { workspace: "packages/scout-for-lol", workloadClass: "library" },
  library("packages/scout-for-lol/packages/data"),
  library("packages/scout-for-lol/packages/design-audit"),
  library("packages/scout-for-lol/packages/domain"),
  library("packages/scout-for-lol/packages/report"),
  library("packages/scout-for-lol/packages/temporal"),
  { workspace: "packages/script-kit", workloadClass: "library" },
  { workspace: "packages/security", workloadClass: "library" },
  { workspace: "packages/storm-theme", workloadClass: "library" },
  { workspace: "packages/swift-config", workloadClass: "library" },
  { workspace: "packages/temporal-observability", workloadClass: "library" },
  library("packages/terraform-provider-apple"),
  library("packages/terraform-provider-asuswrt"),
  { workspace: "packages/test-postgres", workloadClass: "library" },
  { workspace: "packages/text", workloadClass: "library" },
  { workspace: "packages/unix-socket-daemon", workloadClass: "library" },
  { workspace: "packages/version-catalog", workloadClass: "library" },
  { workspace: "packages/voice-assistant", workloadClass: "library" },
  { workspace: "packages/windows-cross-compiler", workloadClass: "library" },
  { workspace: "scripts", workloadClass: "library" },
];
