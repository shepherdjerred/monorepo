import type { Context, Hono, MiddlewareHandler } from "hono";
import { z } from "zod";

import {
  AuditLogQuerySchema,
  CreateGrantRequestSchema,
  FinanceSummaryQuerySchema,
  RotateKeyRequestSchema,
  SessionsQuerySchema,
  SpendReportQuerySchema,
  TurnsQuerySchema,
  UpdateKeyRequestSchema,
  UpdatePlanRequestSchema,
} from "#modules/llm/reports/query-schema.ts";
import {
  NonEmptyTextSchema,
  ProviderSchema,
  TracesQuerySchema,
  UpsertSharedBudgetRequestSchema,
} from "#modules/llm/schema.ts";
import {
  forwardGet,
  forwardValidatedPost,
  parseJsonText,
  registerQueryGet,
  registerUpsertPostPut,
  toSearchParams,
  type QueryRecord,
} from "#modules/llm/server-forward.ts";
import {
  authorizeRequest,
  sendUpstream,
  validationErrorResponse,
  type GatewayRuntime,
} from "#modules/llm/server-payload.ts";

type RouteOptions = {
  readonly runtime: GatewayRuntime;
  readonly writeLimit: MiddlewareHandler;
};

/** Sessions are named by whatever the harness sent, so only the length is known. */
const SessionKeySchema = NonEmptyTextSchema.max(512);

const REPORT_ROUTES: readonly (readonly [
  path: string,
  schema: z.ZodType<QueryRecord>,
])[] = [
  ["/spend", SpendReportQuerySchema],
  ["/spend/daily", SpendReportQuerySchema],
  ["/sessions", SessionsQuerySchema],
  ["/facets", TracesQuerySchema.omit({ limit: true, cursor: true })],
  ["/finance/summary", FinanceSummaryQuerySchema],
  ["/audit-log", AuditLogQuerySchema],
];

const PLAIN_READS = [
  "/catalog",
  "/finance/plans",
  "/finance/grants",
  "/fleet/parity",
  "/shared-budgets",
] as const;

const DELETE_ROUTES = [
  "/keys",
  "/budgets",
  "/shared-budgets",
  "/kill-switches",
  "/finance/grants",
] as const;

async function forwardWithBody(
  context: Context,
  runtime: GatewayRuntime,
  options: {
    readonly method: "POST" | "PATCH";
    readonly param: string;
    readonly paramSchema: z.ZodType<string>;
    readonly bodySchema: z.ZodType;
    readonly upstreamPath: (param: string) => string;
  },
): Promise<Response> {
  const authFailure = await authorizeRequest(context, runtime);
  if (authFailure !== null) return authFailure;
  const param = options.paramSchema.safeParse(context.req.param(options.param));
  if (!param.success) return validationErrorResponse(context, param.error);
  const body = parseJsonText(
    context,
    await context.req.text(),
    options.bodySchema,
  );
  return body.ok
    ? sendUpstream(context, runtime, {
        method: options.method,
        upstreamPath: options.upstreamPath(encodeURIComponent(param.data)),
        body: JSON.stringify(body.data),
      })
    : body.response;
}

async function forwardTurns(
  context: Context,
  runtime: GatewayRuntime,
): Promise<Response> {
  const authFailure = await authorizeRequest(context, runtime);
  if (authFailure !== null) return authFailure;
  const key = SessionKeySchema.safeParse(context.req.param("key"));
  if (!key.success) return validationErrorResponse(context, key.error);
  const query = TurnsQuerySchema.safeParse(context.req.query());
  if (!query.success) return validationErrorResponse(context, query.error);
  return sendUpstream(context, runtime, {
    method: "GET",
    upstreamPath: `/admin/v1/sessions/${encodeURIComponent(key.data)}/turns`,
    query: toSearchParams(query.data),
  });
}

async function forwardDelete(
  context: Context,
  runtime: GatewayRuntime,
  collection: string,
): Promise<Response> {
  const authFailure = await authorizeRequest(context, runtime);
  if (authFailure !== null) return authFailure;
  const id = z.uuid().safeParse(context.req.param("id"));
  return id.success
    ? sendUpstream(context, runtime, {
        method: "DELETE",
        upstreamPath: `/admin/v1${collection}/${id.data}`,
      })
    : validationErrorResponse(context, id.error);
}

export function registerReportRoutes(routes: Hono, options: RouteOptions) {
  const { runtime, writeLimit } = options;
  for (const [path, schema] of REPORT_ROUTES) {
    registerQueryGet(routes, {
      path,
      upstreamPath: `/admin/v1${path}`,
      schema,
      runtime,
    });
  }
  for (const path of PLAIN_READS) {
    routes.get(path, (c) => forwardGet(c, runtime, `/admin/v1${path}`));
  }
  for (const collection of DELETE_ROUTES) {
    routes.delete(`${collection}/:id`, (c) =>
      forwardDelete(c, runtime, collection),
    );
  }
  routes.get("/sessions/:key/turns", (c) => forwardTurns(c, runtime));

  registerUpsertPostPut(routes, {
    path: "/shared-budgets",
    upstreamPath: "/admin/v1/shared-budgets",
    schema: UpsertSharedBudgetRequestSchema,
    writeLimit,
    runtime,
  });
  routes.patch("/keys/:id", writeLimit, (c) =>
    forwardWithBody(c, runtime, {
      method: "PATCH",
      param: "id",
      paramSchema: z.uuid(),
      bodySchema: UpdateKeyRequestSchema,
      upstreamPath: (id) => `/admin/v1/keys/${id}`,
    }),
  );
  routes.post("/keys/:id/rotate", writeLimit, (c) =>
    forwardWithBody(c, runtime, {
      method: "POST",
      param: "id",
      paramSchema: z.uuid(),
      bodySchema: RotateKeyRequestSchema,
      upstreamPath: (id) => `/admin/v1/keys/${id}/rotate`,
    }),
  );
  routes.patch("/finance/plans/:provider", writeLimit, (c) =>
    forwardWithBody(c, runtime, {
      method: "PATCH",
      param: "provider",
      paramSchema: ProviderSchema,
      bodySchema: UpdatePlanRequestSchema,
      upstreamPath: (provider) => `/admin/v1/finance/plans/${provider}`,
    }),
  );
  routes.post("/finance/grants", writeLimit, (c) =>
    forwardValidatedPost(
      c,
      runtime,
      "/admin/v1/finance/grants",
      CreateGrantRequestSchema,
    ),
  );
}
