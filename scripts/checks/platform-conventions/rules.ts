/**
 * Core bidirectional shrinking-allowlist rules and Gates 1–5 allowlists for
 * the unified platform conventions CI gate (`scripts/checks/platform-conventions/index.ts`).
 *
 * Every allowlist exception carries `{ id, reason, owner, removalCondition }`:
 * - New violations fail CI immediately.
 * - Stale allowlist entries fail CI until deleted.
 */

export type GateId =
  | "errors"
  | "otel"
  | "flags"
  | "analytics"
  | "console"
  | "onepassword"
  | "cdk8s"
  | "scheduler";

export const ALL_GATES: readonly GateId[] = [
  "errors",
  "otel",
  "flags",
  "analytics",
  "console",
  "onepassword",
  "cdk8s",
  "scheduler",
] as const;

export type AllowlistEntry = {
  readonly id: string;
  readonly reason: string;
  readonly owner: string;
  readonly removalCondition: string;
};

export type AllowlistEvaluation = {
  readonly unexpected: readonly string[];
  readonly stale: readonly AllowlistEntry[];
  readonly allowlisted: readonly AllowlistEntry[];
  readonly invalidEntries: readonly string[];
};

/**
 * Bidirectional shrinking-allowlist evaluator.
 * New violations fail; stale allowlist entries fail; entries missing
 * `{ reason, owner, removalCondition }` fail.
 */
export function evaluateAllowlist(
  observed: readonly string[],
  allowlist: readonly AllowlistEntry[],
): AllowlistEvaluation {
  const invalidEntries: string[] = [];
  const byId = new Map<string, AllowlistEntry>();

  for (const entry of allowlist) {
    if (
      entry.id.trim() === "" ||
      entry.reason.trim() === "" ||
      entry.owner.trim() === "" ||
      entry.removalCondition.trim() === ""
    ) {
      invalidEntries.push(
        `Allowlist entry "${entry.id}" must provide non-empty id, reason, owner, and removalCondition`,
      );
      continue;
    }
    if (byId.has(entry.id)) {
      invalidEntries.push(`Duplicate allowlist entry "${entry.id}"`);
      continue;
    }
    byId.set(entry.id, entry);
  }

  const observedSet = new Set(observed);
  const unexpected = [...observedSet]
    .filter((item) => !byId.has(item))
    .toSorted();
  const stale = allowlist
    .filter((entry) => !observedSet.has(entry.id))
    .toSorted((left, right) => left.id.localeCompare(right.id));
  const allowlisted = allowlist
    .filter((entry) => observedSet.has(entry.id))
    .toSorted((left, right) => left.id.localeCompare(right.id));

  return { unexpected, stale, allowlisted, invalidEntries };
}

// ---------------------------------------------------------------------------
// Gate 1 (Errors): Legacy `bugsink.sjer.red` cutover references
// ---------------------------------------------------------------------------
export const ERRORS_BUGSINK_URL_ALLOWLIST: readonly AllowlistEntry[] = [
  {
    id: "packages/alert-dashboard/src/test-fixtures/ops-facets.ts",
    reason: "Fixture retaining historical bugsink.sjer.red link shape",
    owner: "ws3-errors",
    removalCondition:
      "Switch fixture URL to logging.sjer.red after bugsink.sjer.red DNS cutover",
  },
  {
    id: "packages/alert-dashboard/src/test-fixtures/ops-snapshot-volume-links.ts",
    reason: "Fixture retaining historical bugsink.sjer.red link shape",
    owner: "ws3-errors",
    removalCondition:
      "Switch fixture URL to logging.sjer.red after bugsink.sjer.red DNS cutover",
  },
  {
    id: "packages/better-skill-capped/src/report-errors.ts",
    reason: "Browser DSN still targets bugsink.sjer.red alias during cutover",
    owner: "ws3-errors",
    removalCondition: "Point browser DSN to logging.sjer.red",
  },
  {
    id: "packages/errors/src/infrastructure/repository-helpers.ts",
    reason:
      "First-party Errors accepts legacy bugsink.sjer.red DSN host during cutover",
    owner: "ws3-errors",
    removalCondition:
      "Retire bugsink.sjer.red ingest alias once all clients use logging.sjer.red",
  },
  {
    id: "packages/homelab/src/cdk8s/src/cdk8s-charts/scout.ts",
    reason: "Scout CSP connect-src keeps bugsink.sjer.red during DSN cutover",
    owner: "ws3-errors",
    removalCondition:
      "Remove bugsink.sjer.red from Scout CSP after logging.sjer.red migration",
  },
  {
    id: "packages/homelab/src/cdk8s/src/resources/errors/index.ts",
    reason:
      "Errors ingest TunnelBinding keeps bugsink.sjer.red compatibility alias",
    owner: "ws3-errors",
    removalCondition:
      "Retire bugsink.sjer.red TunnelBinding after all clients point to logging.sjer.red",
  },
  {
    id: "packages/homelab/src/cdk8s/src/resources/s3-static-sites/sites.ts",
    reason:
      "Static-site CSP connect-src keeps bugsink.sjer.red during DSN cutover",
    owner: "ws3-errors",
    removalCondition:
      "Remove bugsink.sjer.red from static-site CSP headers after cutover",
  },
  {
    id: "packages/homelab/src/platform-model.json",
    reason: "Declares bugsink.sjer.red compatibility TunnelBinding hostname",
    owner: "ws3-errors",
    removalCondition:
      "Delete bugsink.sjer.red from platform-model.json when retiring the alias",
  },
  {
    id: "packages/scout-for-lol/packages/app/src/main.tsx",
    reason: "Scout app fallback DSN references bugsink.sjer.red during cutover",
    owner: "ws3-errors",
    removalCondition: "Switch Scout app DSN to logging.sjer.red",
  },
  {
    id: "packages/scout-for-lol/packages/frontend/src/lib/bugsink.ts",
    reason:
      "Scout marketing frontend DSN references bugsink.sjer.red during cutover",
    owner: "ws3-errors",
    removalCondition: "Switch Scout frontend DSN to logging.sjer.red",
  },
  {
    id: "packages/streambot/src/observability/bugsink.ts",
    reason:
      "Streambot DSN comment/fallback references bugsink.sjer.red during cutover",
    owner: "ws3-errors",
    removalCondition: "Switch Streambot DSN references to logging.sjer.red",
  },
];

// ---------------------------------------------------------------------------
// Gate 2 (OTel): Legacy dialect allowlist & source-init symmetry exceptions
// ---------------------------------------------------------------------------
export const OTEL_LEGACY_DIALECT_ALLOWLIST: readonly AllowlistEntry[] = [
  {
    id: "packages/homelab/src/cdk8s/src/fleet-policy/configured-endpoints.ts",
    reason:
      "Fleet-policy check still inspects TELEMETRY_ENABLED on telemetryEnv() callers",
    owner: "ws3-otel",
    removalCondition:
      "Remove once all telemetryEnv() callers migrate to otelEnv()",
  },
  {
    id: "packages/homelab/src/cdk8s/src/fleet-policy/trace-export.ts",
    reason:
      "Fleet-policy check fails a container that sets TELEMETRY_ENABLED=false",
    owner: "ws3-otel",
    removalCondition: "Remove once no service reads TELEMETRY_ENABLED",
  },
  {
    id: "packages/homelab/src/cdk8s/src/misc/first-party/runtime-env.ts",
    reason:
      "Shared telemetryEnv() bridge emits both canonical OTEL_EXPORTER_OTLP_ENDPOINT and legacy aliases",
    owner: "ws3-otel",
    removalCondition:
      "Delete telemetryEnv() once temporal, scout, streambot, and media workers use otelEnv()",
  },
  {
    id: "packages/homelab/src/cdk8s/src/resources/alert-dashboard/index.ts",
    reason:
      "alert-dashboard still gates tracing on TELEMETRY_ENABLED=true alongside otelEnv()",
    owner: "ws3-otel",
    removalCondition:
      "Switch alert-dashboard tracing bootstrap to OTEL_EXPORTER_OTLP_ENDPOINT presence",
  },
  {
    id: "packages/homelab/src/cdk8s/src/resources/scout/index.ts",
    reason: "Comment references legacy TELEMETRY_ENABLED beside telemetryEnv()",
    owner: "ws3-otel",
    removalCondition: "Migrate Scout chart from telemetryEnv() to otelEnv()",
  },
];

/**
 * Hosted workspaces whose CDK8s source configures no trace export. The
 * rendered check is per container: `CONTAINERS_WITHOUT_TRACE_EXPORT` in
 * `packages/homelab/src/cdk8s/src/fleet-policy/debt-allowlists.ts`.
 */
export const OTEL_MISSING_ENV_ALLOWLIST: readonly AllowlistEntry[] = [
  {
    id: "packages/artifacts",
    reason:
      "The console kit instruments it, but its pod has no collector address or egress",
    owner: "AI-2130",
    removalCondition: "Add otelEnv() and otlpEgress() to its CDK8s source",
  },
  {
    id: "packages/browser",
    reason: "The service has no tracing code",
    owner: "AI-2130",
    removalCondition: "Add initConsoleTracing(), otelEnv() and otlpEgress()",
  },
  {
    id: "packages/feeds",
    reason:
      "The console kit instruments it, but its pod has no collector address or egress",
    owner: "AI-2130",
    removalCondition: "Add otelEnv() and otlpEgress() to its CDK8s source",
  },
  {
    id: "packages/glitter-boys-launcher",
    reason: "The service has no tracing code",
    owner: "AI-2130",
    removalCondition: "Add initConsoleTracing(), otelEnv() and otlpEgress()",
  },
  {
    id: "packages/storm-forum",
    reason: "Neither Flarum's PHP nor the Bun activities have tracing code",
    owner: "AI-2130",
    removalCondition:
      "Instrument both containers and add otelEnv() and otlpEgress()",
  },
  {
    id: "packages/storm-livemap",
    reason: "Served from the Minecraft server pod, with no tracing code",
    owner: "AI-2130",
    removalCondition:
      "Instrument it and configure the collector in the Minecraft chart",
  },
  {
    id: "packages/the-storm",
    reason: "The Minecraft plugins have no tracing code",
    owner: "AI-2130",
    removalCondition:
      "Instrument them and configure the collector in the Minecraft chart",
  },
];

/** Hosted workspaces with no code that starts tracing, or that turn it off. */
export const OTEL_MISSING_INIT_ALLOWLIST: readonly AllowlistEntry[] = [
  {
    id: "packages/media",
    reason:
      "Its Temporal workers run packages/temporal, which starts tracing; the API has no tracing code",
    owner: "AI-2130",
    removalCondition:
      "Trace the media API with initConsoleTracing(), otelEnv() and otlpEgress()",
  },
];

/** Entry points of `TRACE_ENTRY_POINTS` that never start tracing. */
export const UNTRACED_ENTRY_POINT_ALLOWLIST: readonly AllowlistEntry[] = [];

// ---------------------------------------------------------------------------
// Gate 4 (Analytics): Explicitly non-JS / API / webhook / upstream public hosts
// ---------------------------------------------------------------------------
export const NON_ANALYTICS_PUBLIC_HOSTS: ReadonlyMap<string, string> = new Map([
  ["argocd.sjer.red", "Upstream ArgoCD GitOps webhook/UI host"],
  ["bugsink.sjer.red", "Legacy Errors envelope ingest alias (API only)"],
  [
    "homeassistant.sjer.red",
    "Upstream Home Assistant personal home automation host",
  ],
  [
    "logging.sjer.red",
    "First-party Errors envelope ingest endpoint (API only)",
  ],
  ["plex.sjer.red", "Upstream Plex media streaming server"],
  ["pr-bot.sjer.red", "Temporal GitHub webhook receiver (API only)"],
  ["seerr.sjer.red", "Upstream Seerr media request app"],
  ["t.sjer.red", "First-party Analytics ingest endpoint (API only)"],
  [
    "temporal-agent-tasks.sjer.red",
    "Temporal agent-task HTTP ingress (API only)",
  ],
  ["temporal-sleep.sjer.red", "Temporal sleep webhook ingress (API only)"],
  ["woodpecker.sjer.red", "Upstream Woodpecker CI server"],
  [
    "xcode-cloud-webhook.sjer.red",
    "Temporal Xcode Cloud webhook ingress (API only)",
  ],
]);

// ---------------------------------------------------------------------------
// Gate 5 (Console): Operator consoles pending `CONSOLES` registration
// ---------------------------------------------------------------------------
export const CONSOLE_UNREGISTERED_ALLOWLIST: readonly AllowlistEntry[] = [];
