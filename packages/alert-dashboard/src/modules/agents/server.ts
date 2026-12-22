import type { ServerModule } from "#server/platform/module";
import {
  createAuthenticatedProxyModule,
  createHubOperatorCheck,
  resolveHubUpstreamConfig,
  type HubOperatorCheck,
  type HubProxyUpstreamConfig,
  type ResolvedHubUpstream,
} from "#server/platform/upstream-proxy";

export type AgentsUpstreamEnv = {
  readonly AGENTS_INTERNAL_URL?: string | undefined;
  readonly AGENTS_HUB_TOKEN?: string | undefined;
  readonly AGENTS_INGRESS_IDENTITY_DIR?: string | undefined;
  readonly AGENTS_OPERATOR_LOGINS?: string | undefined;
};

export function resolveAgentsUpstreamConfig(
  env: AgentsUpstreamEnv,
): ResolvedHubUpstream | null {
  return resolveHubUpstreamConfig({
    origin: env.AGENTS_INTERNAL_URL,
    token: env.AGENTS_HUB_TOKEN,
    identityDirectory: env.AGENTS_INGRESS_IDENTITY_DIR,
    operatorLogins: env.AGENTS_OPERATOR_LOGINS,
  });
}

export function createAgentsOperatorCheck(options: {
  readonly identityDirectory: string;
  readonly operatorLogins: readonly string[];
  readonly peerAddress: (request: Request) => string | null;
}): HubOperatorCheck {
  return createHubOperatorCheck(options);
}

const ALLOWED_READ_PROCEDURES: ReadonlySet<string> = new Set([
  "agents.list",
  "agents.discover",
  "agents.byKey",
  "agents.ownership",
  "agents.orphans",
  "agents.resolveTarget",
  "agents.transcript",
  "agents.planContent",
  "links.byRef",
  "links.byKind",
  "worktrees.list",
  "plans.list",
  "priorities.list",
  "wakeups.list",
  "dispatch.status",
]);

const WAKEUP_PROCEDURES: ReadonlySet<string> = new Set(["wakeups.list"]);

function parseTrpcProcedures(path: string): readonly string[] | null {
  if (!path.startsWith("/trpc/")) return null;
  const procedures = path.slice("/trpc/".length);
  if (procedures.length === 0 || procedures.includes("/")) return null;
  return procedures.split(",");
}

function isAllowedTrpcPath(path: string): boolean {
  return (
    parseTrpcProcedures(path)?.every((procedure) =>
      ALLOWED_READ_PROCEDURES.has(procedure),
    ) === true
  );
}

function includesWakeupProcedure(path: string): boolean {
  return (
    parseTrpcProcedures(path)?.some((procedure) =>
      WAKEUP_PROCEDURES.has(procedure),
    ) === true
  );
}

export type AgentsServerModuleOptions = {
  readonly ownerWakeupEnabled?: () => Promise<boolean>;
};

export function createAgentsServerModule(
  config: HubProxyUpstreamConfig | null,
  options?: AgentsServerModuleOptions,
): ServerModule {
  return createAuthenticatedProxyModule({
    id: "agents",
    displayName: "Agents",
    apiPrefix: "/api/agents",
    routePattern: "/trpc/*",
    isAllowedPath: isAllowedTrpcPath,
    beforeForward:
      options?.ownerWakeupEnabled === undefined
        ? undefined
        : async (path) => {
            if (!includesWakeupProcedure(path)) return null;
            const enabled = await options.ownerWakeupEnabled?.();
            return enabled === false
              ? {
                  status: 503,
                  error: "Agent owner wakeups are disabled by feature flag",
                }
              : null;
          },
    config,
  });
}
