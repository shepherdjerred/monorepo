import type { ArchiveConfig } from "@shepherdjerred/llm-observability";
import type { TempoClient } from "@shepherdjerred/ops-clients/tempo.ts";
import type { Context } from "hono";
import { z } from "zod";

import type { HubProxyUpstreamConfig } from "#server/platform/upstream-proxy";

import { UNCONFIRMED_WRITE } from "#modules/llm/reports/api-error.ts";

export const PRIVATE_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
} as const;
const UPSTREAM_TIMEOUT_MS = 15_000;
/**
 * For everything that reads the gateway's ledger or archive index. Each query
 * waits up to 15 seconds for its turn and runs for up to 30, and a report has
 * at most two. Hub leaves the gateway time to say so itself.
 */
export const REPORT_TIMEOUT_MS = 95_000;
const ALLOWED_UPSTREAM_STATUSES = new Set([200, 201, 400, 404, 429, 503]);
const OPERATOR_LOGIN_HEADER = "tailscale-user-login";
const ACTOR_HEADER = "x-llm-admin-actor";
const ActorSchema = z.string().regex(/^[\u{20}-\u{7E}]{1,200}$/u);
export const NEXT_CURSOR_HEADER = "x-next-cursor";
/** Set when a trace has more spans than the gateway lists. */
export const TRUNCATED_HEADER = "x-truncated";
/** What a list leaves out, and how long a busy gateway asks to wait. */
const RELAYED_HEADERS = [
  NEXT_CURSOR_HEADER,
  TRUNCATED_HEADER,
  "retry-after",
] as const;
export const NOT_AVAILABLE_STATUS = 501;

export type LlmArchiveReaderFn = (
  config: ArchiveConfig,
  key: string,
) => Promise<string | undefined>;

export type LlmTempoPort = Pick<TempoClient, "getTrace">;

export type LlmGatewayServerConfig = HubProxyUpstreamConfig & {
  readonly archive?: ArchiveConfig | null | undefined;
  readonly archiveReader?: LlmArchiveReaderFn | undefined;
  readonly tempo?: LlmTempoPort | null | undefined;
  readonly openAiComplimentaryTokens?:
    | (() => Promise<number | null>)
    | undefined;
  readonly reportOpenAiComplimentaryFailure?:
    | ((context: Context, error: unknown) => void)
    | undefined;
};

type UpstreamFetch = (url: URL, request: RequestInit) => Promise<Response>;

export type GatewayRuntime = {
  readonly config: LlmGatewayServerConfig | null;
  readonly origin: string | null;
  readonly requestUpstream: UpstreamFetch;
  readonly archive: ArchiveConfig | null;
  readonly archiveReader: LlmArchiveReaderFn;
  readonly tempo: LlmTempoPort | null;
};

function unconfiguredResponse(context: Context): Response {
  return context.json(
    { error: "LLM Gateway has not been configured in Hub" },
    503,
    PRIVATE_HEADERS,
  );
}

export function unavailableResponse(context: Context): Response {
  return context.json(
    { error: "LLM Gateway is currently unavailable" },
    502,
    PRIVATE_HEADERS,
  );
}

/** A write that may have been made, which a reader must not take for a no. */
function unconfirmedResponse(context: Context): Response {
  return context.json({ error: UNCONFIRMED_WRITE }, 504, PRIVATE_HEADERS);
}

/**
 * The running gateway has no such route, which happens while Hub is deployed
 * ahead of it. The gateway answers its own 404s in JSON, so a bare one can only
 * come from its router.
 */
function notAvailableResponse(context: Context): Response {
  return context.json(
    { error: "The running LLM Gateway does not offer this yet" },
    NOT_AVAILABLE_STATUS,
    PRIVATE_HEADERS,
  );
}

export function validationErrorResponse(
  context: Context,
  error: z.ZodError,
): Response {
  return context.json(
    { error: "Invalid request", issues: z.treeifyError(error) },
    400,
    PRIVATE_HEADERS,
  );
}

export async function authorizeRequest(
  context: Context,
  runtime: GatewayRuntime,
): Promise<Response | null> {
  if (runtime.config === null || runtime.origin === null) {
    return unconfiguredResponse(context);
  }
  const failure = await runtime.config.authorize(context.req.raw);
  return failure === null
    ? null
    : context.json({ error: failure.error }, failure.status, PRIVATE_HEADERS);
}

/**
 * Who made the change, for the gateway's audit log. The operator check has
 * already accepted this login from the trusted ingress proxy.
 */
function actorHeaders(context: Context): Record<string, string> {
  const actor = ActorSchema.safeParse(
    context.req.header(OPERATOR_LOGIN_HEADER)?.trim(),
  );
  return actor.success ? { [ACTOR_HEADER]: actor.data } : {};
}

function isJson(response: Response): boolean {
  return (
    response.headers.get("content-type")?.startsWith("application/json") ===
    true
  );
}

function relayUpstream(
  context: Context,
  upstream: Response,
  options: UpstreamRequest,
): Response {
  const write = options.method !== "GET";
  if ([404, 405].includes(upstream.status) && !isJson(upstream)) {
    return notAvailableResponse(context);
  }
  if (!write && upstream.status === 504) {
    return timedOutResponse(context, options);
  }
  if (!ALLOWED_UPSTREAM_STATUSES.has(upstream.status) || !isJson(upstream)) {
    const refused = upstream.status >= 400 && upstream.status < 500;
    return write && !refused
      ? unconfirmedResponse(context)
      : unavailableResponse(context);
  }
  const relayed = RELAYED_HEADERS.flatMap((name) => {
    const value = upstream.headers.get(name);
    return value === null ? [] : [[name, value] as const];
  });
  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      ...PRIVATE_HEADERS,
      "content-type": "application/json",
      ...Object.fromEntries(relayed),
    },
  });
}

function timedOutResponse(
  context: Context,
  { lookup = false }: UpstreamRequest,
): Response {
  const error = lookup
    ? "The LLM Gateway took too long to find this. Try again later."
    : "The LLM Gateway took too long. Choose a shorter time range.";
  return context.json({ error }, 504, PRIVATE_HEADERS);
}

type UpstreamRequest = {
  readonly method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  readonly upstreamPath: string;
  readonly query?: URLSearchParams | undefined;
  readonly body?: string | undefined;
  readonly timeoutMs?: number | undefined;
  /** Finds one thing, so there is no time range to shorten. */
  readonly lookup?: boolean | undefined;
};

export type SendUpstream = (
  context: Context,
  runtime: GatewayRuntime,
  options: UpstreamRequest,
) => Promise<Response>;

export async function sendUpstream(
  context: Context,
  runtime: GatewayRuntime,
  options: UpstreamRequest,
): Promise<Response> {
  if (runtime.config === null || runtime.origin === null) {
    return unconfiguredResponse(context);
  }
  const target = new URL(options.upstreamPath, runtime.origin);
  const write = options.method !== "GET";
  if (options.query !== undefined) target.search = options.query.toString();
  const timeout = AbortSignal.timeout(options.timeoutMs ?? UPSTREAM_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = {
      accept: "application/json",
      authorization: `Bearer ${runtime.config.token}`,
      ...(options.body === undefined
        ? {}
        : { "content-type": "application/json" }),
      ...(write ? actorHeaders(context) : {}),
    };
    const upstream = await runtime.requestUpstream(target, {
      method: options.method,
      redirect: "error",
      signal: AbortSignal.any([context.req.raw.signal, timeout]),
      headers,
      ...(options.body === undefined ? {} : { body: options.body }),
    });
    const response = relayUpstream(context, upstream, options);
    if (response.body !== upstream.body) await upstream.body?.cancel();
    return response;
  } catch {
    if (write) return unconfirmedResponse(context);
    return timeout.aborted
      ? timedOutResponse(context, options)
      : unavailableResponse(context);
  }
}
