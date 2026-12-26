import type { ArchiveConfig } from "@shepherdjerred/llm-observability";
import type { TempoClient } from "@shepherdjerred/ops-clients/tempo.ts";
import type { Context } from "hono";
import { z } from "zod";

import { reportRequestFailure } from "#server/platform/error-reports";
import type { HubProxyUpstreamConfig } from "#server/platform/upstream-proxy";

import {
  ArchiveKeyQuerySchema,
  TraceArchiveRowSchema,
  TraceIdParamSchema,
  TracePayloadHydrationSchema,
  type TraceArchiveRow,
} from "./schema.ts";

export const PRIVATE_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
} as const;
const UPSTREAM_TIMEOUT_MS = 15_000;
const ALLOWED_UPSTREAM_STATUSES = new Set([200, 201, 400, 404, 503]);
const JsonRecordSchema = z.record(z.string(), z.unknown());

export type LlmArchiveReaderFn = (
  config: ArchiveConfig,
  key: string,
) => Promise<string | undefined>;

export type LlmTempoPort = Pick<TempoClient, "getTrace">;

export type LlmGatewayServerConfig = HubProxyUpstreamConfig & {
  readonly archive?: ArchiveConfig | null | undefined;
  readonly archiveReader?: LlmArchiveReaderFn | undefined;
  readonly tempo?: LlmTempoPort | null | undefined;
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

export function unconfiguredResponse(context: Context): Response {
  return context.json(
    { error: "LLM Gateway has not been configured in Hub" },
    503,
    PRIVATE_HEADERS,
  );
}

/** Pass the failure, unless `sendUpstream` has already reported it. */
export function unavailableResponse(
  context: Context,
  error?: unknown,
): Response {
  if (error !== undefined)
    reportRequestFailure(context, error, {
      module: "llm",
      upstream: "llm-gateway",
    });
  return context.json(
    { error: "LLM Gateway is currently unavailable" },
    502,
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

export async function sendUpstream(
  context: Context,
  runtime: GatewayRuntime,
  options: {
    readonly method: "GET" | "POST" | "DELETE";
    readonly upstreamPath: string;
    readonly query?: URLSearchParams | undefined;
    readonly body?: string | undefined;
  },
): Promise<Response> {
  if (runtime.config === null || runtime.origin === null) {
    return unconfiguredResponse(context);
  }
  const target = new URL(options.upstreamPath, runtime.origin);
  if (options.query !== undefined) target.search = options.query.toString();
  try {
    const headers: Record<string, string> = {
      accept: "application/json",
      authorization: `Bearer ${runtime.config.token}`,
      ...(options.body === undefined
        ? {}
        : { "content-type": "application/json" }),
    };
    const upstream = await runtime.requestUpstream(target, {
      method: options.method,
      redirect: "error",
      signal: AbortSignal.any([
        context.req.raw.signal,
        AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      ]),
      headers,
      ...(options.body === undefined ? {} : { body: options.body }),
    });
    if (
      !ALLOWED_UPSTREAM_STATUSES.has(upstream.status) ||
      upstream.headers.get("content-type")?.startsWith("application/json") !==
        true
    ) {
      await upstream.body?.cancel();
      throw new Error(
        `Unexpected LLM Gateway response: HTTP ${String(upstream.status)}`,
      );
    }
    if (upstream.status >= 500) {
      reportRequestFailure(
        context,
        new Error(`LLM Gateway answered HTTP ${String(upstream.status)}`),
        { module: "llm", upstream: "llm-gateway" },
      );
    }
    return new Response(upstream.body, {
      status: upstream.status,
      headers: { ...PRIVATE_HEADERS, "content-type": "application/json" },
    });
  } catch (error) {
    return unavailableResponse(context, error);
  }
}

function parseJsonRecord(
  raw: string | undefined,
): Record<string, unknown> | null {
  if (raw === undefined || raw.trim() === "") return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    const checked = JsonRecordSchema.safeParse(parsed);
    return checked.success ? checked.data : null;
  } catch {
    return null;
  }
}

async function fetchGatewayTraceRows(
  context: Context,
  runtime: GatewayRuntime,
): Promise<
  | { readonly ok: true; readonly rows: readonly TraceArchiveRow[] }
  | { readonly ok: false; readonly response: Response }
> {
  const response = await sendUpstream(context, runtime, {
    method: "GET",
    upstreamPath: "/admin/v1/traces",
    query: new URLSearchParams({ limit: "1000" }),
  });
  if (response.status !== 200) {
    await response.body?.cancel();
    return {
      ok: false,
      response: unavailableResponse(
        context,
        response.status >= 500
          ? undefined
          : new Error(`LLM Gateway answered HTTP ${String(response.status)}`),
      ),
    };
  }
  try {
    const raw: unknown = await response.json();
    const parsed = z.array(TraceArchiveRowSchema).safeParse(raw);
    return parsed.success
      ? { ok: true, rows: parsed.data }
      : {
          ok: false,
          response: unavailableResponse(context, parsed.error),
        };
  } catch (error) {
    return { ok: false, response: unavailableResponse(context, error) };
  }
}

async function readArchivePayload(
  runtime: GatewayRuntime,
  archiveKey: string | null,
): Promise<Record<string, unknown> | null> {
  if (archiveKey === null || runtime.archive === null) return null;
  return parseJsonRecord(
    await runtime.archiveReader(runtime.archive, archiveKey),
  );
}

async function readTempoPayload(
  runtime: GatewayRuntime,
  traceId: string,
): Promise<Record<string, unknown> | null> {
  if (runtime.tempo === null) return null;
  const otlp = await runtime.tempo.getTrace(traceId);
  if (otlp === null) return null;
  const checked = JsonRecordSchema.safeParse(otlp);
  return checked.success ? checked.data : null;
}

function findMatchingTraceRow(
  rows: readonly TraceArchiveRow[],
  traceId: string,
  requestedArchiveKey: string | undefined,
): TraceArchiveRow | null {
  const lower = traceId.toLowerCase();
  if (requestedArchiveKey !== undefined) {
    const exact = rows.find(
      (row) =>
        row.trace_id.toLowerCase() === lower &&
        row.archive_key === requestedArchiveKey,
    );
    if (exact !== undefined) return exact;
  }
  return rows.find((row) => row.trace_id.toLowerCase() === lower) ?? null;
}

function resolveHydrationSource(
  archiveObject: Record<string, unknown> | null,
  tempoTrace: Record<string, unknown> | null,
): "archive" | "tempo" | "both" | "none" {
  if (archiveObject !== null && tempoTrace !== null) return "both";
  if (archiveObject !== null) return "archive";
  if (tempoTrace !== null) return "tempo";
  return "none";
}

export async function handleTracePayload(
  context: Context,
  runtime: GatewayRuntime,
): Promise<Response> {
  const authFailure = await authorizeRequest(context, runtime);
  if (authFailure !== null) return authFailure;
  const parsedTraceId = TraceIdParamSchema.safeParse(
    context.req.param("traceId"),
  );
  if (!parsedTraceId.success)
    return validationErrorResponse(context, parsedTraceId.error);

  const rawArchiveKey = context.req.query("archive_key");
  let requestedArchiveKey: string | undefined;
  if (rawArchiveKey !== undefined) {
    const parsedArchiveKey = ArchiveKeyQuerySchema.safeParse(rawArchiveKey);
    if (!parsedArchiveKey.success)
      return validationErrorResponse(context, parsedArchiveKey.error);
    requestedArchiveKey = parsedArchiveKey.data;
  }

  const traceRowsResult = await fetchGatewayTraceRows(context, runtime);
  if (!traceRowsResult.ok) return traceRowsResult.response;

  const traceId = parsedTraceId.data;
  const summary = findMatchingTraceRow(
    traceRowsResult.rows,
    traceId,
    requestedArchiveKey,
  );
  const archiveKey = requestedArchiveKey ?? summary?.archive_key ?? null;
  let archiveObject: Record<string, unknown> | null;
  let tempoTrace: Record<string, unknown> | null;
  try {
    [archiveObject, tempoTrace] = await Promise.all([
      readArchivePayload(runtime, archiveKey),
      readTempoPayload(runtime, traceId),
    ]);
  } catch (error) {
    return unavailableResponse(context, error);
  }

  if (archiveObject === null && tempoTrace === null && summary === null) {
    return context.json({ error: "Trace not found" }, 404, PRIVATE_HEADERS);
  }
  const source = resolveHydrationSource(archiveObject, tempoTrace);

  return context.json(
    TracePayloadHydrationSchema.parse({
      trace_id: traceId,
      source,
      archive_object: archiveObject,
      tempo_trace: tempoTrace,
      summary,
    }),
    200,
    PRIVATE_HEADERS,
  );
}
