import { readArchiveObject } from "@shepherdjerred/llm-observability";

import type { ServerModule } from "#server/platform/module";
import {
  createHubOperatorCheck,
  resolveHubUpstreamConfig,
  type HubOperatorCheck,
  type ResolvedHubUpstream,
} from "#server/platform/upstream-proxy";

import type { LlmGatewayServerConfig } from "./server-payload.ts";
import { createLlmGatewayHttpModule } from "./server-routes.ts";

type LlmGatewayUpstreamEnv = {
  readonly LLM_GATEWAY_URL?: string | undefined;
  readonly LLM_GATEWAY_ADMIN_TOKEN?: string | undefined;
  readonly LLM_GATEWAY_INGRESS_IDENTITY_DIR?: string | undefined;
  readonly LLM_GATEWAY_OPERATOR_LOGINS?: string | undefined;
  readonly AGENTS_INGRESS_IDENTITY_DIR?: string | undefined;
  readonly AGENTS_OPERATOR_LOGINS?: string | undefined;
};

/**
 * Resolves LLM Gateway upstream settings, falling back to `AGENTS_*` for
 * ingress identity directory and operator logins.
 */
export function resolveLlmGatewayUpstreamConfig(
  env: LlmGatewayUpstreamEnv,
): ResolvedHubUpstream | null {
  return resolveHubUpstreamConfig({
    origin: env.LLM_GATEWAY_URL,
    token: env.LLM_GATEWAY_ADMIN_TOKEN,
    identityDirectory:
      env.LLM_GATEWAY_INGRESS_IDENTITY_DIR ?? env.AGENTS_INGRESS_IDENTITY_DIR,
    operatorLogins:
      env.LLM_GATEWAY_OPERATOR_LOGINS ?? env.AGENTS_OPERATOR_LOGINS,
  });
}

export function createLlmGatewayOperatorCheck(options: {
  readonly identityDirectory: string;
  readonly operatorLogins: readonly string[];
  readonly peerAddress: (request: Request) => string | null;
}): HubOperatorCheck {
  return createHubOperatorCheck(options);
}

export function createLlmGatewayServerModule(
  config: LlmGatewayServerConfig | null,
): ServerModule {
  return createLlmGatewayHttpModule(config, readArchiveObject);
}
