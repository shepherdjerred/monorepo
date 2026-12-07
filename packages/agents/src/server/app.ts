import {
  createConsoleRegistry,
  createConsoleServer,
  machineToken,
  tailscaleIdentity,
  type ConsoleServer,
  type IdentityScheme,
  type MachineCredential,
} from "@shepherdjerred/console-server";
import { AGENT_STATUSES } from "#shared/contract.ts";
import {
  createMemoryBrimArchive,
  type AgentsArchive,
} from "#infrastructure/brim-archive.ts";
import { InMemoryAgentsRepository } from "#infrastructure/in-memory-repository.ts";
import type { AgentsRepository } from "#infrastructure/repository.ts";
import { mountBrimRoutes } from "#server/brim-routes.ts";
import type {
  BearerScope,
  BearerTokensConfig,
  TailscaleConfig,
} from "#server/config.ts";
import { appRouter } from "#server/router.ts";

export type CreateAgentsServerOptions = {
  readonly port?: number;
  readonly hostname?: string;
  readonly repository?: AgentsRepository;
  readonly archive?: AgentsArchive;
  readonly tokens?: BearerTokensConfig;
  readonly tailscale?: TailscaleConfig;
  readonly staticDir?: string;
  readonly spaFallback?: boolean;
  readonly now?: () => Date;
  readonly enforceAuth?: boolean;
  readonly onShutdown?: () => Promise<void>;
};

const SCOPE_GRANTS: Readonly<Record<BearerScope, readonly string[]>> = {
  hub: ["hub", "read"],
  device: ["device", "read", "write", "ops"],
  macbook: ["macbook", "publish"],
  service: ["service", "read", "write", "ops"],
  scheduler: ["scheduler", "read", "ops", "sync"],
};

function buildMachineCredentials(
  tokens: BearerTokensConfig,
): MachineCredential[] {
  const credentials: MachineCredential[] = [];
  for (const scope of [
    "hub",
    "device",
    "macbook",
    "service",
    "scheduler",
  ] as const) {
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

async function renderAgentsMetrics(
  repository: AgentsRepository,
  archive: AgentsArchive,
): Promise<string> {
  const counts = await repository.countByStatus();
  const activeTotal = counts.active + counts.idle + counts.blocked;
  const lastSuccess = archive.status().lastSuccessfulSyncAt;
  const archiveSeconds =
    lastSuccess === null ? 0 : Math.floor(Date.parse(lastSuccess) / 1000);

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
    "# HELP brim_archive_last_success_timestamp_seconds Unix timestamp of the last successful Brim archive sync",
    "# TYPE brim_archive_last_success_timestamp_seconds gauge",
    `brim_archive_last_success_timestamp_seconds{service="agents"} ${String(archiveSeconds)}`,
  ];
  return lines.join("\n");
}

export function createAgentsServer(
  options: CreateAgentsServerOptions = {},
): ConsoleServer {
  const repository = options.repository ?? new InMemoryAgentsRepository();
  const archive = options.archive ?? createMemoryBrimArchive();
  const tokens = options.tokens ?? {};
  const now = options.now ?? (() => new Date());
  const schemes = buildIdentitySchemes(tokens, options.tailscale);
  const enforceAuth =
    options.enforceAuth ??
    (Object.keys(tokens).length > 0 || options.tailscale?.required === true);

  const registry = createConsoleRegistry("agents");
  const originalMetrics = registry.metrics.bind(registry);
  registry.metrics = async () => {
    const [base, extra] = await Promise.all([
      originalMetrics(),
      renderAgentsMetrics(repository, archive),
    ]);
    return `${base.trimEnd()}\n${extra}\n`;
  };

  return createConsoleServer({
    name: "agents",
    errorReporting: {
      dsn: Bun.env["BUGSINK_DSN"],
      environment: Bun.env["ENVIRONMENT"] ?? "production",
      release: Bun.env["VERSION"],
    },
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
        now,
        enforceAuth,
      }),
    },
    routes: (app) => {
      mountBrimRoutes(app, { repository, archive, tokens, now });
    },
    ...(options.staticDir === undefined
      ? {}
      : { staticDir: options.staticDir }),
    ...(options.spaFallback === undefined
      ? {}
      : { spaFallback: options.spaFallback }),
    onShutdown: async () => {
      archive.close();
      await repository.close();
      await options.onShutdown?.();
    },
  });
}
