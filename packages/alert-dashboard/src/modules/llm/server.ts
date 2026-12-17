import { readArchiveObject } from "@shepherdjerred/llm-observability";
import type { Context, Hono, MiddlewareHandler } from "hono";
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
  SpendQuerySchema,
  ToggleKeyRequestSchema,
  TracesQuerySchema,
  UpsertAliasRequestSchema,
  UpsertBudgetRequestSchema,
  UpsertKillSwitchRequestSchema,
} from "./schema.ts";
import {
  PRIVATE_HEADERS,
  authorizeRequest,
  handleTracePayload,
  sendUpstream,
  validationErrorResponse,
  type GatewayRuntime,
  type LlmGatewayServerConfig,
} from "./server-payload.ts";

const WRITE_BODY_LIMIT_BYTES = 64 * 1024;
const READY_TIMEOUT_MS = 3000;

export type LlmGatewayUpstreamEnv = {
  readonly LLM_GATEWAY_URL?: string | undefined;
  readonly LLM_GATEWAY_ADMIN_TOKEN?: string | undefined;
  readonly LLM_GATEWAY_INGRESS_IDENTITY_DIR?: string | undefined;
  readonly LLM_GATEWAY_OPERATOR_LOGINS?: string | undefined;
  readonly BRIM_INGRESS_IDENTITY_DIR?: string | undefined;
  readonly BRIM_OPERATOR_LOGINS?: string | undefined;
  readonly AGENTS_INGRESS_IDENTITY_DIR?: string | undefined;
  readonly AGENTS_OPERATOR_LOGINS?: string | undefined;
};

/**
 * Resolves LLM Gateway upstream settings, falling back to `BRIM_*` then
 * `AGENTS_*` for ingress identity directory and operator logins.
 */
export function resolveLlmGatewayUpstreamConfig(
  env: LlmGatewayUpstreamEnv,
): ResolvedHubUpstream | null {
  return resolveHubUpstreamConfig({
    origin: env.LLM_GATEWAY_URL,
    token: env.LLM_GATEWAY_ADMIN_TOKEN,
    identityDirectory:
      env.LLM_GATEWAY_INGRESS_IDENTITY_DIR ??
      env.BRIM_INGRESS_IDENTITY_DIR ??
      env.AGENTS_INGRESS_IDENTITY_DIR,
    operatorLogins:
      env.LLM_GATEWAY_OPERATOR_LOGINS ??
      env.BRIM_OPERATOR_LOGINS ??
      env.AGENTS_OPERATOR_LOGINS,
  });
}

export function createLlmGatewayOperatorCheck(options: {
  readonly identityDirectory: string;
  readonly operatorLogins: readonly string[];
  readonly peerAddress: (request: Request) => string | null;
}): HubOperatorCheck {
  return createHubOperatorCheck(options);
}

function parseJsonText<T>(
  context: Context,
  rawText: string,
  schema: z.ZodType<T>,
):
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly response: Response } {
  let rawJson: unknown;
  try {
    rawJson = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      response: context.json(
        { error: "Invalid JSON body" },
        400,
        PRIVATE_HEADERS,
      ),
    };
  }
  const parsed = schema.safeParse(rawJson);
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, response: validationErrorResponse(context, parsed.error) };
}

async function forwardGet(
  context: Context,
  runtime: GatewayRuntime,
  upstreamPath: string,
  query?: URLSearchParams,
): Promise<Response> {
  const authFailure = await authorizeRequest(context, runtime);
  return (
    authFailure ??
    sendUpstream(context, runtime, { method: "GET", upstreamPath, query })
  );
}

async function forwardValidatedPost<T>(
  context: Context,
  runtime: GatewayRuntime,
  upstreamPath: string,
  schema: z.ZodType<T>,
): Promise<Response> {
  const authFailure = await authorizeRequest(context, runtime);
  if (authFailure !== null) return authFailure;
  const parsed = parseJsonText(context, await context.req.text(), schema);
  return parsed.ok
    ? sendUpstream(context, runtime, {
        method: "POST",
        upstreamPath,
        body: JSON.stringify(parsed.data),
      })
    : parsed.response;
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

function registerQueryGet(
  routes: Hono,
  options: {
    readonly path: string;
    readonly upstreamPath: string;
    readonly schema: z.ZodType<Record<string, string | number | undefined>>;
    readonly runtime: GatewayRuntime;
  },
): void {
  routes.get(options.path, async (context) => {
    const authFailure = await authorizeRequest(context, options.runtime);
    if (authFailure !== null) return authFailure;
    const parsedQuery = options.schema.safeParse(context.req.query());
    if (!parsedQuery.success)
      return validationErrorResponse(context, parsedQuery.error);
    const query = new URLSearchParams();
    for (const [key, val] of Object.entries(parsedQuery.data)) {
      if (val !== undefined) query.set(key, String(val));
    }
    return sendUpstream(context, options.runtime, {
      method: "GET",
      upstreamPath: options.upstreamPath,
      query,
    });
  });
}

function registerUpsertPostPut<T>(
  routes: Hono,
  options: {
    readonly path: string;
    readonly upstreamPath: string;
    readonly schema: z.ZodType<T>;
    readonly writeLimit: MiddlewareHandler;
    readonly runtime: GatewayRuntime;
  },
): void {
  const handler = (c: Context) =>
    forwardValidatedPost(
      c,
      options.runtime,
      options.upstreamPath,
      options.schema,
    );
  routes.post(options.path, options.writeLimit, handler);
  routes.put(options.path, options.writeLimit, handler);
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
      routes.get("/keys", (c) => forwardGet(c, runtime, "/admin/v1/keys"));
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
      });
      routes.get("/traces/:traceId/payload", (c) =>
        handleTracePayload(c, runtime),
      );
      registerQueryGet(routes, {
        path: "/spend",
        upstreamPath: "/admin/v1/spend",
        schema: SpendQuerySchema,
        runtime,
      });
    },
  };
}
