import type { ServerModule } from "#server/platform/module";
import {
  createAuthenticatedProxyModule,
  createHubOperatorCheck,
  resolveHubUpstreamConfig,
  type HubOperatorCheck,
  type HubProxyUpstreamConfig,
  type ResolvedHubUpstream,
} from "#server/platform/upstream-proxy";

export type BrimUpstreamEnv = {
  readonly BRIM_API_URL?: string | undefined;
  readonly BRIM_HUB_TOKEN?: string | undefined;
  readonly BRIM_INGRESS_IDENTITY_DIR?: string | undefined;
  readonly BRIM_OPERATOR_LOGINS?: string | undefined;
  readonly AGENTS_INTERNAL_URL?: string | undefined;
  readonly AGENTS_HUB_TOKEN?: string | undefined;
  readonly AGENTS_INGRESS_IDENTITY_DIR?: string | undefined;
  readonly AGENTS_OPERATOR_LOGINS?: string | undefined;
};

export function createBrimOperatorCheck(options: {
  readonly identityDirectory: string;
  readonly operatorLogins: readonly string[];
  readonly peerAddress: (request: Request) => string | null;
}): HubOperatorCheck {
  return createHubOperatorCheck(options);
}

/**
 * Resolves Brim's upstream proxy settings, falling back to `AGENTS_*` when
 * `BRIM_API_URL` (or the corresponding `BRIM_*` setting) is unset so `/brim`
 * keeps working after `brim-service` is retired into `packages/agents`.
 */
export function resolveBrimUpstreamConfig(
  env: BrimUpstreamEnv,
): ResolvedHubUpstream | null {
  return resolveHubUpstreamConfig(
    {
      origin: env.BRIM_API_URL,
      token: env.BRIM_HUB_TOKEN,
      identityDirectory: env.BRIM_INGRESS_IDENTITY_DIR,
      operatorLogins: env.BRIM_OPERATOR_LOGINS,
    },
    {
      origin: env.AGENTS_INTERNAL_URL,
      token: env.AGENTS_HUB_TOKEN,
      identityDirectory: env.AGENTS_INGRESS_IDENTITY_DIR,
      operatorLogins: env.AGENTS_OPERATOR_LOGINS,
    },
  );
}

const READ_PATH =
  /^\/v1\/(?:overview|priorities|history\/(?:sessions(?:\/[1-9]\d*)?|search|facets|usage|blocks|captures(?:\/[1-9]\d*)?))$/u;

export function createBrimServerModule(
  config: HubProxyUpstreamConfig | null,
): ServerModule {
  return createAuthenticatedProxyModule({
    id: "brim",
    displayName: "Brim",
    apiPrefix: "/api/brim",
    routePattern: "/v1/*",
    isAllowedPath: (path) => READ_PATH.test(path),
    config,
  });
}
