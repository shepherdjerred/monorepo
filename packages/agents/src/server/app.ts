import {
  consoleErrorReportingFromEnv,
  createConsoleRegistry,
  createConsoleServer,
  machineToken,
  tailscaleIdentity,
  type ConsoleEnv,
  type ConsoleServer,
  type IdentityScheme,
  type MachineCredential,
} from "@shepherdjerred/console-server";
import type { Context } from "hono";
import { AGENT_STATUSES } from "#shared/contract.ts";
import { DispatchController } from "#domain/dispatch/dispatcher.ts";
import type { IncidentSweepMetrics } from "#domain/dispatch/incident-sweep.ts";
import { InMemoryAssignmentsStore } from "#infrastructure/dispatch/in-memory-assignments.ts";
import { createLlmGatewayQuotaSource } from "#infrastructure/dispatch/llm-gateway-quotas.ts";
import { createTrackerForumLeasesSource } from "#infrastructure/dispatch/tracker-forum-leases.ts";
import { InMemoryAgentsRepository } from "#infrastructure/in-memory-repository.ts";
import {
  createNoopUsageClient,
  type LlmGatewayUsageClient,
} from "#infrastructure/llm-gateway-usage.ts";
import {
  createMemoryArchive,
  type AgentsArchive,
} from "#infrastructure/plan-store.ts";
import type { AgentsRepository } from "#infrastructure/repository.ts";
import { NoopExecutionRuntime } from "#infrastructure/runtime/herdr-runtime.ts";
import {
  DEFAULT_HUB_PUBLIC_ORIGIN,
  type BearerScope,
  type BearerTokensConfig,
  type TailscaleConfig,
} from "#server/config.ts";
import { mountPriorityRoutes } from "#server/priority-routes.ts";
import { appRouter } from "#server/router.ts";

export type CreateAgentsServerOptions = {
  readonly port?: number;
  readonly hostname?: string;
  readonly repository?: AgentsRepository;
  readonly archive?: AgentsArchive;
  readonly usageClient?: LlmGatewayUsageClient;
  readonly dispatcher?: DispatchController;
  readonly tokens?: BearerTokensConfig;
  readonly tailscale?: TailscaleConfig;
  readonly hubPublicOrigin?: string;
  readonly now?: () => Date;
  readonly enforceAuth?: boolean;
  readonly onShutdown?: () => Promise<void>;
};

const SCOPE_GRANTS: Readonly<Record<BearerScope, readonly string[]>> = {
  hub: ["hub", "read"],
  device: ["device", "read", "write", "ops"],
  service: ["service", "read", "write", "ops"],
  scheduler: ["scheduler", "read", "ops", "sync"],
};

function buildMachineCredentials(
  tokens: BearerTokensConfig,
): MachineCredential[] {
  const credentials: MachineCredential[] = [];
  for (const scope of ["hub", "device", "service", "scheduler"] as const) {
    const token = tokens[scope];
    if (token !== undefined) {
      credentials.push({
        id: `agents-${scope}`,
        token,
        scopes: SCOPE_GRANTS[scope],
      });
    }
  }
  return credentials;
}

function buildIdentitySchemes(
  tokens: BearerTokensConfig,
  tailscale: TailscaleConfig | undefined,
): IdentityScheme[] {
  const schemes: IdentityScheme[] = [];
  const credentials = buildMachineCredentials(tokens);
  if (credentials.length > 0) {
    schemes.push(machineToken({ credentials }));
  }
  if (tailscale !== undefined) {
    schemes.push(
      tailscaleIdentity({
        trustedProxies: tailscale.trustedProxies,
        required: tailscale.required,
        ...(tailscale.operatorLogins === undefined
          ? {}
          : { operatorLogins: tailscale.operatorLogins }),
        ...(tailscale.publicOrigin === undefined
          ? {}
          : { publicOrigin: tailscale.publicOrigin }),
      }),
    );
  }
  return schemes;
}

function renderIncidentSweepMetrics(
  sweep: IncidentSweepMetrics | null,
): string[] {
  if (sweep === null) return [];
  const oldest =
    sweep.oldestUnownedSeconds === null
      ? []
      : [
          "# HELP agents_incident_unowned_oldest_seconds Age of the oldest incident without a commander",
          "# TYPE agents_incident_unowned_oldest_seconds gauge",
          `agents_incident_unowned_oldest_seconds{service="agents"} ${String(sweep.oldestUnownedSeconds)}`,
        ];
  return [
    ...oldest,
    "# HELP agents_incident_sweep_last_success_timestamp_seconds Last successful incident sweep, or process start",
    "# TYPE agents_incident_sweep_last_success_timestamp_seconds gauge",
    `agents_incident_sweep_last_success_timestamp_seconds{service="agents"} ${String(Math.floor(sweep.lastSuccessAt.getTime() / 1000))}`,
  ];
}

async function renderAgentsMetrics(
  repository: AgentsRepository,
  sweep: IncidentSweepMetrics | null,
): Promise<string> {
  const counts = await repository.countByStatus();
  const activeTotal = counts.active + counts.idle + counts.blocked;

  const lines: string[] = [
    "# HELP agents_active_total Number of live (active, idle, blocked) agents",
    "# TYPE agents_active_total gauge",
    `agents_active_total{service="agents"} ${String(activeTotal)}`,
    "# HELP agents_stale_total Number of stale agents",
    "# TYPE agents_stale_total gauge",
    `agents_stale_total{service="agents"} ${String(counts.stale)}`,
    "# HELP agents_by_status Number of registered agents by status",
    "# TYPE agents_by_status gauge",
    ...AGENT_STATUSES.map(
      (status) =>
        `agents_by_status{service="agents",status="${status}"} ${String(counts[status])}`,
    ),
    ...renderIncidentSweepMetrics(sweep),
  ];
  return lines.join("\n");
}

function redirectToHub(
  c: Context<ConsoleEnv>,
  hubOrigin: string,
  targetPath: string,
): Response {
  const search = new URL(c.req.url).search;
  return c.redirect(`${hubOrigin}${targetPath}${search}`, 302);
}

export function createAgentsServer(
  options: CreateAgentsServerOptions = {},
): ConsoleServer {
  const repository = options.repository ?? new InMemoryAgentsRepository();
  const archive = options.archive ?? createMemoryArchive();
  const usageClient = options.usageClient ?? createNoopUsageClient();
  const tokens = options.tokens ?? {};
  const now = options.now ?? (() => new Date());
  const dispatcher =
    options.dispatcher ??
    new DispatchController({
      assignments: new InMemoryAssignmentsStore(),
      agents: repository,
      runtime: new NoopExecutionRuntime({ now }),
      quotas: createLlmGatewayQuotaSource(),
      forumLeases: createTrackerForumLeasesSource(),
      workers: [],
      now,
    });
  const hubOrigin = (
    options.hubPublicOrigin ?? DEFAULT_HUB_PUBLIC_ORIGIN
  ).replace(/\/+$/u, "");
  const schemes = buildIdentitySchemes(tokens, options.tailscale);
  const enforceAuth =
    options.enforceAuth ??
    (Object.keys(tokens).length > 0 || options.tailscale?.required === true);

  const registry = createConsoleRegistry("agents");
  const originalMetrics = registry.metrics.bind(registry);
  registry.metrics = async () => {
    const [base, extra] = await Promise.all([
      originalMetrics(),
      renderAgentsMetrics(repository, dispatcher.incidentSweepMetrics()),
    ]);
    return `${base.trimEnd()}\n${extra}\n`;
  };

  return createConsoleServer({
    name: "agents",
    errorReporting: consoleErrorReportingFromEnv(),
    port: options.port ?? 7460,
    idleTimeout: 255,
    ...(options.hostname === undefined ? {} : { hostname: options.hostname }),
    identity: schemes,
    metrics: { registry },
    health: {
      ready: {
        database: () => repository.ping(),
      },
    },
    trpc: {
      router: appRouter,
      createContext: ({ identity, requestId }) => ({
        identity,
        requestId,
        repository,
        archive,
        usageClient,
        dispatcher,
        now,
        enforceAuth,
      }),
    },
    routes: (app) => {
      mountPriorityRoutes(app, { repository, tokens, now });
      app.get("/", (c) => redirectToHub(c, hubOrigin, "/agents"));
      app.get("/a/:key", (c) =>
        redirectToHub(
          c,
          hubOrigin,
          `/agents/${encodeURIComponent(c.req.param("key"))}`,
        ),
      );
      app.get("/archive", (c) =>
        redirectToHub(c, hubOrigin, "/agents/archive"),
      );
    },
    onShutdown: async () => {
      archive.close();
      await repository.close();
      await options.onShutdown?.();
    },
  });
}
