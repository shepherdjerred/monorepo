import { readArchiveObject } from "@shepherdjerred/llm-observability";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";

import type { ServerModule } from "#server/platform/module";
import {
  createHubOperatorCheck,
  resolveHubUpstreamConfig,
  type HubOperatorCheck,
  type ResolvedHubUpstream,
} from "#server/platform/upstream-proxy";

import {
  AliasSlugSchema,
  BudgetsQuerySchema,
  CreateVirtualKeyInputSchema,
  SetPriorityRequestSchema,
  ToggleKeyRequestSchema,
  TracesQuerySchema,
  UpsertAliasRequestSchema,
  UpsertBudgetRequestSchema,
  UpsertKillSwitchRequestSchema,
} from "./schema.ts";
import { registerReportRoutes } from "./reports/routes.ts";
import {
  forwardGet,
  forwardValidatedPost,
  parseJsonText,
  registerQueryGet,
  registerUpsertPostPut,
} from "./server-forward.ts";
import {
  PRIVATE_HEADERS,
  REPORT_TIMEOUT_MS,
  authorizeRequest,
  sendUpstream,
  validationErrorResponse,
  type GatewayRuntime,
  type LlmGatewayServerConfig,
} from "./server-payload.ts";
import { handleTracePayload } from "./traces/payload-route.ts";

const WRITE_BODY_LIMIT_BYTES = 64 * 1024;
const READY_TIMEOUT_MS = 3000;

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

async function handleToggleKey(
  context: Context,
  runtime: GatewayRuntime,
): Promise<Response> {
  const authFailure = await authorizeRequest(context, runtime);
  if (authFailure !== null) return authFailure;
  const parsedId = z.uuid().safeParse(context.req.param("id"));
  if (!parsedId.success)
    return validationErrorResponse(context, parsedId.error);
  const rawText = await context.req.text();
  let body: string | undefined;
  if (rawText.trim() !== "") {
    const parsedBody = parseJsonText(context, rawText, ToggleKeyRequestSchema);
    if (!parsedBody.ok) return parsedBody.response;
    body = JSON.stringify(parsedBody.data);
  }
  return sendUpstream(context, runtime, {
    method: "POST",
    upstreamPath: `/admin/v1/keys/${encodeURIComponent(parsedId.data)}/toggle`,
    body,
  });
}

export function createLlmGatewayServerModule(
  config: LlmGatewayServerConfig | null,
): ServerModule {
  const runtime: GatewayRuntime = {
    config,
    origin: config === null ? null : new URL(config.origin).origin,
    requestUpstream: config?.fetch ?? globalThis.fetch,
    archive: config?.archive ?? null,
    archiveReader: config?.archiveReader ?? readArchiveObject,
    tempo: config?.tempo ?? null,
  };
  const writeLimit = bodyLimit({
    maxSize: WRITE_BODY_LIMIT_BYTES,
    onError: (context) =>
      context.json({ error: "Payload too large" }, 413, PRIVATE_HEADERS),
  });

  return {
    id: "llm",
    ready: async () => {
      if (runtime.origin === null) return false;
      try {
        const response = await runtime.requestUpstream(
          new URL("/healthz", runtime.origin),
          {
            signal: AbortSignal.timeout(READY_TIMEOUT_MS),
            redirect: "error",
          },
        );
        await response.body?.cancel();
        return response.ok;
      } catch {
        return false;
      }
    },
    register(routes) {
      routes.post("/keys", writeLimit, (c) =>
        forwardValidatedPost(
          c,
          runtime,
          "/admin/v1/keys",
          CreateVirtualKeyInputSchema,
        ),
      );
      routes.post("/keys/:id/toggle", writeLimit, (c) =>
        handleToggleKey(c, runtime),
      );

      registerQueryGet(routes, {
        path: "/budgets",
        upstreamPath: "/admin/v1/budgets",
        schema: BudgetsQuerySchema,
        runtime,
      });
      registerUpsertPostPut(routes, {
        path: "/budgets",
        upstreamPath: "/admin/v1/budgets",
        schema: UpsertBudgetRequestSchema,
        writeLimit,
        runtime,
      });

      routes.get("/aliases", (c) =>
        forwardGet(c, runtime, "/admin/v1/aliases"),
      );
      registerUpsertPostPut(routes, {
        path: "/aliases",
        upstreamPath: "/admin/v1/aliases",
        schema: UpsertAliasRequestSchema,
        writeLimit,
        runtime,
      });
      routes.delete("/aliases/:alias", async (c) => {
        const authFailure = await authorizeRequest(c, runtime);
        if (authFailure !== null) return authFailure;
        const parsedAlias = AliasSlugSchema.safeParse(c.req.param("alias"));
        if (!parsedAlias.success)
          return validationErrorResponse(c, parsedAlias.error);
        return sendUpstream(c, runtime, {
          method: "DELETE",
          upstreamPath: `/admin/v1/aliases/${encodeURIComponent(parsedAlias.data)}`,
        });
      });

      routes.get("/kill-switches", (c) =>
        forwardGet(c, runtime, "/admin/v1/kill-switches"),
      );
      registerUpsertPostPut(routes, {
        path: "/kill-switches",
        upstreamPath: "/admin/v1/kill-switches",
        schema: UpsertKillSwitchRequestSchema,
        writeLimit,
        runtime,
      });

      routes.get("/quotas", (c) => forwardGet(c, runtime, "/admin/v1/quotas"));
      routes.get("/priorities", (c) =>
        forwardGet(c, runtime, "/admin/v1/priorities"),
      );
      registerUpsertPostPut(routes, {
        path: "/priorities",
        upstreamPath: "/admin/v1/priorities",
        schema: SetPriorityRequestSchema,
        writeLimit,
        runtime,
      });

      registerQueryGet(routes, {
        path: "/traces",
        upstreamPath: "/admin/v1/traces",
        schema: TracesQuerySchema,
        runtime,
        timeoutMs: REPORT_TIMEOUT_MS,
      });
      routes.get("/traces/:traceId/payload", (c) =>
        handleTracePayload(c, runtime),
      );
      registerReportRoutes(routes, { runtime, writeLimit });
    },
  };
}
