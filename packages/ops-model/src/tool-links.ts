import {
  loadPlatformSurfaces,
  type RawPlatformSurfaces,
} from "./surfaces/platform-surfaces-schema.ts";
import type { Link } from "./snapshot.ts";

/**
 * Browser-facing tool hosts. These are tailnet or public product URLs, not
 * deployment settings: in-cluster service addresses are unreachable from a
 * browser, so deep links always use these hosts.
 */
export const TOOL_HOSTS = {
  woodpecker: "https://woodpecker.sjer.red",
  github: "https://github.com/shepherdjerred/monorepo",
  argocd: "https://argocd.tailnet-1a49.ts.net",
  grafana: "https://grafana.tailnet-1a49.ts.net",
  temporal: "https://temporal-ui.tailnet-1a49.ts.net",
  prometheus: "https://prometheus.tailnet-1a49.ts.net",
  alertmanager: "https://alertmanager.tailnet-1a49.ts.net",
  homeassistant: "https://homeassistant.tailnet-1a49.ts.net",
} as const;

/**
 * Browser-facing hosts of the first-party apps, for the same reason as
 * `TOOL_HOSTS`. Hub (the `alert-dashboard` workload) answers on `hub` only.
 */
export const APP_HOSTS = {
  hub: "https://hub.tailnet-1a49.ts.net",
  agents: "https://agents.tailnet-1a49.ts.net",
  analytics: "https://analytics.tailnet-1a49.ts.net",
  tracker: "https://tracker.tailnet-1a49.ts.net",
  artifacts: "https://artifacts.tailnet-1a49.ts.net",
  delivery: "https://delivery.tailnet-1a49.ts.net",
  errors: "https://errors.tailnet-1a49.ts.net",
  flags: "https://flags.tailnet-1a49.ts.net",
  experiments: "https://experiments.tailnet-1a49.ts.net",
  golink: "https://go.tailnet-1a49.ts.net",
  feeds: "https://feeds.tailnet-1a49.ts.net",
  media: "https://media.tailnet-1a49.ts.net",
  tasknotes: "https://tasknotes.tailnet-1a49.ts.net",
  mail: "https://mail.tailnet-1a49.ts.net",
  charts: "https://charts.tailnet-1a49.ts.net",
  ciCache: "https://ci-cache.tailnet-1a49.ts.net",
  testEngine: "https://tests.tailnet-1a49.ts.net",
} as const;

export const EXPERIMENTS_REVIEW_PATH = "/experiments?view=due";

const parsedSurfaces: RawPlatformSurfaces = loadPlatformSurfaces();

export type HubModuleSurface = RawPlatformSurfaces["hubModules"][number];
export type OperatorConsoleSurface = Omit<
  RawPlatformSurfaces["operatorConsoles"][number],
  "errorsProject"
>;
export type PersonalAppSurface = RawPlatformSurfaces["personalApps"][number];
export type ExternalToolSurface = RawPlatformSurfaces["externalTools"][number];
export type PlatformIconKey = OperatorConsoleSurface["icon"];
export type HubModuleId = HubModuleSurface["id"];
export type OperatorConsoleId = OperatorConsoleSurface["id"];
export type PersonalAppId = PersonalAppSurface["id"];
export type ExternalToolId = ExternalToolSurface["id"];
export type PlatformSurfaces = {
  readonly hubModules: readonly HubModuleSurface[];
  readonly operatorConsoles: readonly OperatorConsoleSurface[];
  readonly personalApps: readonly PersonalAppSurface[];
  readonly externalTools: readonly ExternalToolSurface[];
};

/**
 * Single authoritative inventory of first-party Hub modules, tailnet operator
 * consoles, personal apps, and external ops tools.
 */
export const PLATFORM_SURFACES: PlatformSurfaces = {
  hubModules: parsedSurfaces.hubModules,
  operatorConsoles: parsedSurfaces.operatorConsoles.map(
    ({ errorsProject: _errorsProject, ...rest }) => rest,
  ),
  personalApps: parsedSurfaces.personalApps,
  externalTools: parsedSurfaces.externalTools,
};

export type ConsoleLinkGroup = "Apps" | "Tools";

export type ConsoleLink = {
  readonly id: string;
  readonly label: string;
  readonly url: string;
  readonly group: ConsoleLinkGroup;
};

/** Every first-party app and outside tool the consoles link to, derived from `PLATFORM_SURFACES`. */
export const CONSOLE_LINKS: readonly ConsoleLink[] = [
  ...PLATFORM_SURFACES.operatorConsoles.map((entry): ConsoleLink => ({
    id: entry.id,
    label: entry.label,
    url: entry.host,
    group: "Apps",
  })),
  ...PLATFORM_SURFACES.personalApps.map((entry): ConsoleLink => ({
    id: entry.id,
    label: entry.label,
    url: entry.host,
    group: "Apps",
  })),
  ...PLATFORM_SURFACES.externalTools.map((entry): ConsoleLink => ({
    id: entry.id,
    label: entry.label,
    url: entry.host,
    group: "Tools",
  })),
];

/** Maps catalog `serviceId` to its operator console `id`, derived from `PLATFORM_SURFACES`. */
export const SERVICE_CONSOLE_MAP: Readonly<Record<string, OperatorConsoleId>> =
  Object.fromEntries(
    PLATFORM_SURFACES.operatorConsoles.map((entry) => [
      entry.serviceId,
      entry.id,
    ]),
  );

export type ConsoleErrorProject = {
  readonly consoleId: OperatorConsoleId;
  readonly slug: string;
  readonly host: string;
  readonly hostname: string;
  readonly projectId: number | null;
  readonly publicKey: string | null;
};

function buildConsoleErrorProject(
  consoleId: OperatorConsoleId,
): ConsoleErrorProject | null {
  const entry = parsedSurfaces.operatorConsoles.find(
    (item) => item.id === consoleId,
  );
  if (
    entry?.errorsProjectSlug === undefined ||
    entry.errorsProjectSlug === null
  ) {
    return null;
  }
  const creds = entry.errorsProject;
  return {
    consoleId,
    slug: entry.errorsProjectSlug,
    host: entry.host,
    hostname: new URL(entry.host).hostname,
    projectId: creds?.id ?? null,
    publicKey:
      creds === null ? null : `${creds.keyParts[0]}${creds.keyParts[1]}`,
  };
}

/** Browser error-reporting metadata for every operator console, derived from `PLATFORM_SURFACES`. */
export const CONSOLE_ERROR_PROJECTS: Readonly<
  Record<OperatorConsoleId, ConsoleErrorProject | null>
> = {
  hub: buildConsoleErrorProject("hub"),
  tracker: buildConsoleErrorProject("tracker"),
  delivery: buildConsoleErrorProject("delivery"),
  errors: buildConsoleErrorProject("errors"),
  flags: buildConsoleErrorProject("flags"),
  analytics: buildConsoleErrorProject("analytics"),
  artifacts: buildConsoleErrorProject("artifacts"),
  "test-engine": buildConsoleErrorProject("test-engine"),
  mail: buildConsoleErrorProject("mail"),
  feeds: buildConsoleErrorProject("feeds"),
  golink: buildConsoleErrorProject("golink"),
  charts: buildConsoleErrorProject("charts"),
  "ci-cache": buildConsoleErrorProject("ci-cache"),
  agents: buildConsoleErrorProject("agents"),
  experiments: buildConsoleErrorProject("experiments"),
};

const WOODPECKER_REPOSITORY_ID = 1;
const TEMPORAL_NAMESPACE = "prod";

function url(host: string, path: string) {
  return new URL(path, `${host}/`).toString();
}

export function woodpeckerPipelineLink(pipelineNumber: number): Link {
  return {
    kind: "woodpecker",
    label: `Woodpecker #${String(pipelineNumber)}`,
    url: url(
      TOOL_HOSTS.woodpecker,
      `repos/${String(WOODPECKER_REPOSITORY_ID)}/pipeline/${String(pipelineNumber)}`,
    ),
  };
}

export function woodpeckerStepLink(
  pipelineNumber: number,
  step: { pid: number; name: string },
): Link {
  return {
    kind: "woodpecker",
    label: `Woodpecker step ${step.name}`,
    url: url(
      TOOL_HOSTS.woodpecker,
      `repos/${String(WOODPECKER_REPOSITORY_ID)}/pipeline/${String(pipelineNumber)}/${String(step.pid)}`,
    ),
  };
}

export function githubCommitLink(sha: string): Link {
  return {
    kind: "github",
    label: `GitHub commit ${sha.slice(0, 7)}`,
    url: `${TOOL_HOSTS.github}/commit/${encodeURIComponent(sha)}`,
  };
}

export function githubPullRequestLink(number: number): Link {
  return {
    kind: "github",
    label: `GitHub PR #${String(number)}`,
    url: `${TOOL_HOSTS.github}/pull/${String(number)}`,
  };
}

export function argocdApplicationLink(application: string): Link {
  return {
    kind: "argocd",
    label: `Argo CD ${application}`,
    url: url(
      TOOL_HOSTS.argocd,
      `applications/argocd/${encodeURIComponent(application)}`,
    ),
  };
}

export function grafanaDashboardLink(uid: string): Link {
  return {
    kind: "grafana",
    label: `Grafana ${uid}`,
    url: url(TOOL_HOSTS.grafana, `d/${encodeURIComponent(uid)}`),
  };
}

export function temporalWorkflowLink(workflowId: string): Link {
  return {
    kind: "temporal",
    label: "Temporal workflow",
    url: url(
      TOOL_HOSTS.temporal,
      `namespaces/${TEMPORAL_NAMESPACE}/workflows/${encodeURIComponent(workflowId)}`,
    ),
  };
}

export function bugsinkLink(): Link {
  return { kind: "bugsink", label: "Errors", url: url(APP_HOSTS.errors, "") };
}

export function analyticsUrl(path = ""): string {
  return url(APP_HOSTS.analytics, path);
}

export function analyticsDashboardUrl(
  dashboardId: string,
  siteKey?: string,
): string {
  const target = new URL(
    `dashboards/${encodeURIComponent(dashboardId)}`,
    `${APP_HOSTS.analytics}/`,
  );
  if (siteKey !== undefined && siteKey !== "") {
    target.searchParams.set("siteKey", siteKey);
  }
  return target.toString();
}

export function analyticsSiteUrl(siteKey?: string): string {
  return analyticsDashboardUrl("website-metrics", siteKey);
}

export function analyticsEventsUrl(siteKey?: string): string {
  const target = new URL("events", `${APP_HOSTS.analytics}/`);
  if (siteKey !== undefined && siteKey !== "") {
    target.searchParams.set("siteKey", siteKey);
  }
  return target.toString();
}

export function analyticsLink(label = "Analytics", path = ""): Link {
  return { kind: "analytics", label, url: analyticsUrl(path) };
}

export function hubReportsUrl(): string {
  return url(APP_HOSTS.hub, "reports");
}

export function hubReportRunUrl(reportRunId: string): string {
  return url(APP_HOSTS.hub, `reports/runs/${encodeURIComponent(reportRunId)}`);
}

export function hubDigestRunUrl(
  kind: "daily" | "weekly",
  periodKey: string,
): string {
  return url(
    APP_HOSTS.hub,
    `reports/digests/${encodeURIComponent(kind)}/${encodeURIComponent(periodKey)}`,
  );
}

export function hubIncidentMailUrl(outboxId: string): string {
  return url(APP_HOSTS.hub, `reports/mail/${encodeURIComponent(outboxId)}`);
}

export function hubReportsLink(): Link {
  return { kind: "hub", label: "Hub Reports", url: hubReportsUrl() };
}

export function hubReportRunLink(reportRunId: string): Link {
  return {
    kind: "hub",
    label: "Hub report",
    url: hubReportRunUrl(reportRunId),
  };
}

export function hubDigestRunLink(
  kind: "daily" | "weekly",
  periodKey: string,
): Link {
  return {
    kind: "hub",
    label: `Hub ${kind} digest ${periodKey}`,
    url: hubDigestRunUrl(kind, periodKey),
  };
}

export function hubIncidentMailLink(outboxId: string): Link {
  return {
    kind: "hub",
    label: "Hub incident mail",
    url: hubIncidentMailUrl(outboxId),
  };
}

export function hubTracesUrl(): string {
  return url(APP_HOSTS.hub, "traces");
}

export function hubTraceDetailUrl(traceId: string): string {
  return url(APP_HOSTS.hub, `traces/${encodeURIComponent(traceId)}`);
}

export function hubTracesLink(): Link {
  return { kind: "hub", label: "Hub Traces", url: hubTracesUrl() };
}

export function hubTraceDetailLink(traceId: string): Link {
  return {
    kind: "hub",
    label: `Hub trace ${traceId.slice(0, 8)}`,
    url: hubTraceDetailUrl(traceId),
  };
}

function buildGrafanaExploreUrl(grafanaUrl: string, panes: unknown): string {
  const explore = new URL("explore", `${grafanaUrl.replace(/\/+$/u, "")}/`);
  explore.searchParams.set("schemaVersion", "1");
  explore.searchParams.set("orgId", "1");
  explore.searchParams.set("panes", JSON.stringify(panes));
  return explore.toString();
}

/** Grafana Explore Loki log query targeting correlated logs for a given `traceId`. */
export function grafanaLokiTraceExploreUrl(input: {
  grafanaUrl: string;
  traceId: string;
  fromMs?: number;
  toMs?: number;
}): string {
  const datasource = { type: "loki", uid: "loki" };
  const range =
    input.fromMs === undefined || input.toMs === undefined
      ? { from: "now-24h", to: "now" }
      : {
          from: String(Math.max(0, input.fromMs - 5 * 60_000)),
          to: String(input.toMs + 5 * 60_000),
        };
  return buildGrafanaExploreUrl(input.grafanaUrl, {
    a: {
      datasource: datasource.uid,
      queries: [
        {
          refId: "A",
          datasource,
          editorMode: "code",
          queryType: "range",
          expr: `{namespace=~".+"} |= ${JSON.stringify(input.traceId)}`,
        },
      ],
      range,
    },
  });
}

/** First-party chart-version metadata for a published Helm chart. */
export function chartmuseumChartLink(name: string, version: string): Link {
  return {
    kind: "registry",
    label: `Chart ${name} ${version}`,
    url: url(
      APP_HOSTS.charts,
      `api/charts/${encodeURIComponent(name)}/${encodeURIComponent(version)}`,
    ),
  };
}

/** Grafana Explore flamegraph link targeting Pyroscope scoped to `{namespace="<namespace>"}`. */
export function grafanaPyroscopeExploreUrl(input: {
  grafanaUrl: string;
  namespace: string;
  service?: string;
}): string {
  const datasource = {
    type: "grafana-pyroscope-datasource",
    uid: "pyroscope",
  };
  return buildGrafanaExploreUrl(input.grafanaUrl, {
    a: {
      datasource: datasource.uid,
      queries: [
        {
          refId: "A",
          datasource,
          queryType: "both",
          profileTypeId: "process_cpu:cpu:nanoseconds:cpu:nanoseconds",
          labelSelector: `{namespace=${JSON.stringify(input.namespace)}}`,
        },
      ],
      range: { from: "now-1h", to: "now" },
    },
  });
}
