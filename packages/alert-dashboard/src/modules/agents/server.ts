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
  readonly BRIM_API_URL?: string | undefined;
  readonly BRIM_HUB_TOKEN?: string | undefined;
  readonly BRIM_INGRESS_IDENTITY_DIR?: string | undefined;
  readonly BRIM_OPERATOR_LOGINS?: string | undefined;
};

export function resolveAgentsUpstreamConfig(
  env: AgentsUpstreamEnv,
): ResolvedHubUpstream | null {
  return resolveHubUpstreamConfig(
    {
      origin: env.AGENTS_INTERNAL_URL,
      token: env.AGENTS_HUB_TOKEN,
      identityDirectory: env.AGENTS_INGRESS_IDENTITY_DIR,
      operatorLogins: env.AGENTS_OPERATOR_LOGINS,
    },
    {
      origin: env.BRIM_API_URL,
      token: env.BRIM_HUB_TOKEN,
      identityDirectory: env.BRIM_INGRESS_IDENTITY_DIR,
      operatorLogins: env.BRIM_OPERATOR_LOGINS,
    },
  );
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
  "worktrees.list",
  "plans.list",
  "brim.overview",
  "brim.quotas",
  "brim.priorities",
]);

function isAllowedTrpcPath(path: string): boolean {
  if (!path.startsWith("/trpc/")) return false;
  const procedures = path.slice("/trpc/".length);
  if (procedures.length === 0 || procedures.includes("/")) return false;
  return procedures
    .split(",")
    .every((procedure) => ALLOWED_READ_PROCEDURES.has(procedure));
}

export function createAgentsServerModule(
  config: HubProxyUpstreamConfig | null,
): ServerModule {
  return createAuthenticatedProxyModule({
    id: "agents",
    displayName: "Agents",
    apiPrefix: "/api/agents",
    routePattern: "/trpc/*",
    isAllowedPath: isAllowedTrpcPath,
    config,
  });
}
