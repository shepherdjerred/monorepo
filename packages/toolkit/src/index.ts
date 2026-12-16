#!/usr/bin/env bun

import path from "node:path";
import { requiredCredentialsFor } from "#lib/credential-commands.ts";
import { resolveCredentials } from "#lib/credentials.ts";
import { runGitSpiceInvocation } from "#lib/git-spice/run.ts";
import {
  buildPassthroughInvocation,
  isCredentialFreePassthrough,
  runPassthrough,
} from "#lib/passthrough.ts";
import {
  formatToolkitVersion,
  warnIfInstalledBinaryStale,
} from "#lib/version/staleness.ts";
import {
  handleWoodpeckerPipelineLsJson,
  handleWoodpeckerPipelineShowJson,
  isWoodpeckerPipelineLsJson,
  isWoodpeckerPipelineShowJson,
} from "#lib/woodpecker/pipeline-ls.ts";

const TOOLKIT_VERSION = "0.1.0";

function printUsage(): void {
  console.log(`
toolkit - the monorepo command hub

Usage:
  toolkit <command> [arguments...]

Platform commands (native CLI passthroughs):
  gh          GitHub CLI (GH_REPO=shepherdjerred/monorepo)
  woodpecker  Woodpecker CI CLI
  git-spice   Stacked branch and PR workflow (alias: spice)
  grafana     GCX (homelab Grafana, brokered token)
  prom        GCX metrics (homelab Grafana)
  loki        GCX logs (homelab Grafana)
  tempo       GCX traces (homelab Grafana)
  temporal    Temporal CLI (--profile homelab)
  argocd      Argo CD CLI (homelab server, --grpc-web)
  cf          Cloudflare CLI
  tailscale   Tailscale CLI
  talosctl    Talos CLI (homelab os:admin talosconfig over a pipe)
  turbo       Turborepo CLI (homelab ci-cache read-only remote cache via Keychain/DPAPI)

Credential helpers (no secrets on disk):
  kube credential              kubectl exec plugin for the homelab admin user
  aws credential <PROFILE>     AWS credential_process for S3-compatible profiles
  run --env NAME[,NAME] -- CMD Run CMD with the named credentials in its env
  credentials flush [NAME...]  Drop cached 1Password reads after a rotation
  credentials references --json Show effective op:// locators without values

Monorepo workflows:
  tracker <COMMAND>           First-party issues, comments, votes and actor identity
  experiments <COMMAND>       Plan, run, and review experiments in Hub
  forum <COMMAND>             Agent notices, discussions, and replies
  artifacts <COMMAND>         Publish for review, wait for comments, reply (publish, wait, reply)
  incident <COMMAND>          Shared-system incidents: check, wait, take, declare, resolve
  security <COMMAND>          Hub security attack surface: summary, projects, points, findings, stale
  agent <COMMAND>             Central Agent Registry: whoami, ls, discover, show,
                              transcript, plan, ownership, orphans, reach, send,
                              link, daemon, identity-hook, backfill
  ci wait [PR]                Block until merge readiness or an actionable blocker
  ci wait --main              Block until main's own verifying run passes or fails
  ci explain|main|load        Failure evidence, main health, and CI capacity
  brim [--provider <id>] [--dry-run]  Start a session on the least-used AI subscription
  pr health [PR_NUMBER]        Check merge, exact-head Woodpecker CI, and review
  pr land [PR]                 Wait for exact-head readiness, then squash-merge
  pr asset [PR] <FILE|DIR...>  Upload review media to public.sjer.red
  share <public|private> <PATH...>  Share files by URL (private = tailnet-only;
                               public = world-readable, only when asked)
  pr review <ACTION> <PR>      Inspect or resolve review-provider findings
  deployed [SELECTOR]          Trace a commit or service to the live homelab
  deploy <COMMAND>            Select, promote, approve, and inspect releases
  service <new|activate>      Scaffold a Hub module or hosted service, or activate a prepared one
  screenshot <PKG> [ROUTE]     Start a site and capture a browser screenshot
  screenshot-server <PKG>      Start a site without browser credentials
  alerts <list|show>           Query the durable alert ledger
  ops summary [--needs-me]     Summarize the homelab ops snapshot
  scout ops <ACTION>           Operate Scout's durable pipeline without a browser
  promotion <ACTION> [TARGET]  Operate The Storm promotion agents and posting history
  errors <SUBCOMMAND>          Query and triage first-party error tracking
  analytics <SUBCOMMAND>       Query first-party analytics, dashboards, friction, and SQL
  flags <COMMAND>              Read and apply deployment flag documents
  discord <SUBCOMMAND>         Use the local Discord session daemon
  mc <SUBCOMMAND>              Drive Minecraft sandboxes (WorldEdit, console, snapshots)
  history <SUBCOMMAND>         Search private local agent history
  gsc <SUBCOMMAND>             Google Search Console (read-only: sites, query, inspect, sitemaps)
  bing <SUBCOMMAND>            Bing Webmaster Tools and IndexNow URL submission
  edge <SUBCOMMAND>            Cloudflare edge, AI-bot, RUM, DNS, R2, and Speed analytics
  perf <SUBCOMMAND>            PageSpeed Insights, CrUX CWV, CrUX History, and local Lighthouse
  seo <SUBCOMMAND>             Zero-credential SEO, AI-readiness, and sitemap audit
  insights <SUBCOMMAND>        Unified cross-source diagnosis (GSC + Bing + Edge + Analytics + SEO)
  audit <PKG|URL>              Single-boot local site quality battery (axe + Lighthouse + SEO + health)
  tend <SUBCOMMAND>            Inspect and reap orphaned local dev resources
  expose <http|tcp> <PORT>     Expose a local port on Tailscale Serve with a lease

Global options:
  --version                    Print toolkit version
  --help, -h                   Print this help

Passthrough behavior:
  Arguments after a platform command are passed to the native CLI unchanged.
  Explicit flags and environment values override the defaults shown above.

Examples:
  toolkit gh pr view
  toolkit woodpecker pipeline ls shepherdjerred/monorepo
  toolkit prom query 'up == 0'
  toolkit loki query '{namespace="temporal"}'
  toolkit incident check --system main-ci
  toolkit incident wait --system delivery
  toolkit pr health
  toolkit share private report.pdf
  toolkit brim --dry-run
  toolkit deployed scout/prod
  toolkit ops summary --needs-me
  toolkit history recent --since 7d
  toolkit history search "kubernetes" --since 30d
  toolkit history show <ID> --query "kubernetes"
  toolkit artifacts publish report.pdf
  toolkit artifacts wait
  toolkit gsc query --site sjer.red --since 28d --limit 10
  toolkit edge bots --zone sjer.red --host sjer.red --paths
  toolkit perf local sjer-red / --preset mobile
  toolkit seo check https://sjer.red --limit 25
  toolkit insights report sjer.red
  toolkit audit glitter-boys
  toolkit tend status
  toolkit expose http 3000
`);
}

type SubcommandHandler = (
  subcommand: string | undefined,
  args: string[],
) => Promise<void>;

/** Workflow commands dispatched as `<command> <subcommand> [args...]`. */
const SUBCOMMAND_HANDLERS = new Map<string, () => Promise<SubcommandHandler>>([
  [
    "artifacts",
    () =>
      import("./commands/artifacts/handler.ts").then(
        (m) => m.handleArtifactsCommand,
      ),
  ],
  [
    "forum",
    () => import("./handlers/forum.ts").then((m) => m.handleForumCommand),
  ],
  [
    "incident",
    () =>
      import("./handlers/incident/index.ts").then(
        (m) => m.handleIncidentCommand,
      ),
  ],
  [
    "security",
    () =>
      import("./commands/security/handler.ts").then(
        (m) => m.handleSecurityCommand,
      ),
  ],
  [
    "promotion",
    () =>
      import("./handlers/promotion.ts").then((m) => m.handlePromotionCommand),
  ],
  [
    "tracker",
    () => import("./handlers/tracker.ts").then((m) => m.handleTrackerCommand),
  ],
  [
    "experiments",
    () =>
      import("./handlers/experiments/index.ts").then(
        (m) => m.handleExperimentsCommand,
      ),
  ],
  [
    "agent",
    () => import("./commands/agent.ts").then((m) => m.handleAgentCommand),
  ],
  ["ci", () => import("./handlers/ci.ts").then((m) => m.handleCiCommand)],
  [
    "deploy",
    () => import("./handlers/deploy.ts").then((m) => m.handleDeployCommand),
  ],
  [
    "service",
    () =>
      import("./handlers/service/index.ts").then((m) => m.handleServiceCommand),
  ],
  [
    "alerts",
    () => import("./handlers/alerts.ts").then((m) => m.handleAlertsCommand),
  ],
  ["ops", () => import("./handlers/ops.ts").then((m) => m.handleOpsCommand)],
  [
    "scout",
    () => import("./handlers/scout.ts").then((m) => m.handleScoutCommand),
  ],
  [
    "errors",
    () =>
      import("./handlers/errors/index.ts").then((m) => m.handleErrorsCommand),
  ],
  [
    "analytics",
    () =>
      import("./handlers/analytics/index.ts").then(
        (m) => m.handleAnalyticsCommand,
      ),
  ],
  [
    "flags",
    () => import("./handlers/flags/index.ts").then((m) => m.handleFlagsCommand),
  ],
  [
    "discord",
    () => import("./handlers/discord.ts").then((m) => m.handleDiscordCommand),
  ],
  ["mc", () => import("./handlers/mc.ts").then((m) => m.handleMcCommand)],
  [
    "share",
    () =>
      import("./commands/share/handler.ts").then((m) => m.handleShareCommand),
  ],
  [
    "history",
    () => import("./handlers/history.ts").then((m) => m.handleHistoryCommand),
  ],
  [
    "gsc",
    () =>
      import("./handlers/web-insights/gsc.ts").then((m) => m.handleGscCommand),
  ],
  [
    "bing",
    () =>
      import("./handlers/web-insights/bing.ts").then(
        (m) => m.handleBingCommand,
      ),
  ],
  [
    "edge",
    () =>
      import("./handlers/web-insights/edge.ts").then(
        (m) => m.handleEdgeCommand,
      ),
  ],
  [
    "perf",
    () =>
      import("./handlers/web-insights/perf.ts").then(
        (m) => m.handlePerfCommand,
      ),
  ],
  [
    "seo",
    () =>
      import("./handlers/web-insights/seo.ts").then((m) => m.handleSeoCommand),
  ],
  [
    "insights",
    () =>
      import("./handlers/web-insights/insights.ts").then(
        (m) => m.handleInsightsCommand,
      ),
  ],
  [
    "tend",
    async () => {
      const mod = await import("./commands/tend/tend.ts");
      return mod.handleTendCommand;
    },
  ],
  [
    "expose",
    async () => {
      const mod = await import("./commands/tend/expose.ts");
      return mod.handleExposeCommand;
    },
  ],
]);

/**
 * Brokered credentials resolve into Bun.env just in time; passthrough
 * children inherit exactly the assembled env. Discord proceeds when either
 * identity resolves since bot and user tokens serve different commands.
 * `daemon status`/`stop` never resolve: they only read daemon state.
 */
async function resolveCommandCredentials(
  command: string,
  args: readonly string[],
): Promise<void> {
  const subcommand = args[1];
  // Commands that validate help and arguments before lazily resolving credentials.
  if (
    command === "ci" ||
    command === "deploy" ||
    command === "pr" ||
    command === "gsc" ||
    command === "bing" ||
    command === "edge" ||
    command === "perf" ||
    command === "insights"
  ) {
    return;
  }
  if (
    command === "discord" &&
    subcommand === "daemon" &&
    (args[2] === "status" || args[2] === "stop")
  ) {
    return;
  }
  if (command !== "discord") {
    await resolveCredentials(
      requiredCredentialsFor(command, subcommand, Bun.env, args.slice(1)),
    );
    return;
  }
  const names = requiredCredentialsFor(
    command,
    subcommand,
    Bun.env,
    args.slice(1),
  );
  const failures: string[] = [];
  for (const name of names) {
    try {
      await resolveCredentials([name]);
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (names.length > 0 && failures.length === names.length) {
    throw new Error(failures.join("\n"));
  }
}

/** Commands that resolve their own credentials and never export them. */
async function runBrokeredCommand(
  command: string,
  args: readonly string[],
): Promise<number | null> {
  switch (command) {
    case "talosctl": {
      const { runTalosctl } = await import("./commands/brokered/talosctl.ts");
      return runTalosctl(args);
    }
    case "turbo": {
      const { runTurbo } = await import("./commands/brokered/turbo.ts");
      return runTurbo(args);
    }
    case "kube": {
      if (args[0] !== "credential") {
        console.error("Usage: toolkit kube credential");
        return 2;
      }
      const { runKubeCredential } =
        await import("./commands/brokered/kube-credential.ts");
      return runKubeCredential(args.slice(1));
    }
    case "aws": {
      if (args[0] !== "credential") {
        console.error("Usage: toolkit aws credential <PROFILE>");
        return 2;
      }
      const { runAwsCredential } =
        await import("./commands/brokered/aws-credential.ts");
      return runAwsCredential(args.slice(1));
    }
    case "run": {
      const { runWithCredentials } = await import("./commands/brokered/run.ts");
      return runWithCredentials(args);
    }
    case "credentials": {
      const { runCredentialsCommand } =
        await import("./commands/brokered/credentials.ts");
      return runCredentialsCommand(args);
    }
    default:
      return null;
  }
}

async function dispatchBuiltinCommand(
  command: string,
  args: readonly string[],
): Promise<void> {
  const subcommand = args[1];
  const loadSubcommandHandler = SUBCOMMAND_HANDLERS.get(command);
  if (loadSubcommandHandler !== undefined) {
    const handler = await loadSubcommandHandler();
    await handler(subcommand, args.slice(2));
    return;
  }
  switch (command) {
    case "pr": {
      const { handlePrCommand } = await import("./handlers/pr.ts");
      await handlePrCommand(subcommand, args.slice(2));
      return;
    }
    case "deployed": {
      const { handleDeployedCommand } = await import("./handlers/deployed.ts");
      await handleDeployedCommand(subcommand, args.slice(1));
      return;
    }
    case "screenshot": {
      const { handleScreenshotCommand } =
        await import("./handlers/screenshot.ts");
      await handleScreenshotCommand(subcommand, args.slice(1));
      return;
    }
    case "screenshot-server": {
      const { screenshotServerCommand } =
        await import("./commands/screenshot/server.ts");
      if (subcommand === undefined || args.length !== 2) {
        console.error("Usage: toolkit screenshot-server <package>");
        process.exit(1);
      }
      await screenshotServerCommand(subcommand);
      return;
    }
    case "brim": {
      const { handleBrimCommand } = await import("./handlers/brim.ts");
      await handleBrimCommand(args.slice(1));
      return;
    }
    case "audit": {
      const { handleAuditCommand } =
        await import("./handlers/web-insights/audit.ts");
      await handleAuditCommand(args.slice(1));
      return;
    }
    default:
      console.error(`Unknown command: ${command}`);
      printUsage();
      process.exit(1);
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const invokedBinary = path.win32.basename(process.execPath).toLowerCase();
  if (invokedBinary === "turbo" || invokedBinary === "turbo.exe") {
    const { runTurbo } = await import("./commands/brokered/turbo.ts");
    process.exit(await runTurbo(args));
  }
  const command = args[0];

  if (
    command === "--help" ||
    command === "-h" ||
    command === undefined ||
    command.length === 0
  ) {
    printUsage();
    return;
  }

  if (command === "--version" || command === "version") {
    console.log(formatToolkitVersion(TOOLKIT_VERSION));
    return;
  }

  const brokeredExit = await runBrokeredCommand(command, args.slice(1));
  if (brokeredExit !== null) {
    process.exit(brokeredExit);
  }

  if (!isCredentialFreePassthrough(command, args.slice(1))) {
    await resolveCommandCredentials(command, args);
  }

  if (isWoodpeckerPipelineLsJson(command, args.slice(1))) {
    await handleWoodpeckerPipelineLsJson(args.slice(1));
    return;
  }

  if (isWoodpeckerPipelineShowJson(command, args.slice(1))) {
    await handleWoodpeckerPipelineShowJson(args.slice(1));
    return;
  }

  const passthrough = buildPassthroughInvocation(
    command,
    args.slice(1),
    Bun.env,
  );
  if (passthrough !== null) {
    const code =
      command === "git-spice" || command === "spice"
        ? await runGitSpiceInvocation(passthrough)
        : await runPassthrough(passthrough);
    process.exit(code);
  }

  warnIfInstalledBinaryStale();
  await dispatchBuiltinCommand(command, args);
}

try {
  await main();
} catch (error: unknown) {
  console.error("Fatal error:", error);
  process.exit(1);
}
