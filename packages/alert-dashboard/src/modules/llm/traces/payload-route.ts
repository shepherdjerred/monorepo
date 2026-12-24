/** Opens one archived request: its ledger row, its archive and its Tempo trace. */
import type { Context } from "hono";
import { z } from "zod";

import {
  ArchiveKeyQuerySchema,
  TraceArchiveRowSchema,
  TraceIdParamSchema,
  TracePayloadHydrationSchema,
  type TraceArchiveRow,
} from "#modules/llm/schema.ts";
import {
  authorizeRequest,
  NOT_AVAILABLE_STATUS,
  PRIVATE_HEADERS,
  REPORT_TIMEOUT_MS,
  sendUpstream,
  TRUNCATED_HEADER,
  unavailableResponse,
  validationErrorResponse,
  type GatewayRuntime,
} from "#modules/llm/server-payload.ts";

const JsonRecordSchema = z.record(z.string(), z.unknown());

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
  traceId: string,
): Promise<
  | {
      readonly ok: true;
      /** Of this trace only. */
      readonly rows: readonly TraceArchiveRow[];
      /** The trace has more requests than these. */
      readonly cut: boolean;
    }
  | { readonly ok: false; readonly response: Response }
> {
  let response = await sendUpstream(context, runtime, {
    method: "GET",
    upstreamPath: `/admin/v1/traces/${encodeURIComponent(traceId)}`,
    timeoutMs: REPORT_TIMEOUT_MS,
    lookup: true,
  });
  if (response.status === 404) {
    await response.body?.cancel();
    return { ok: true, rows: [], cut: false };
  }
  // A gateway without the lookup still lists its newest traces.
  if (response.status === NOT_AVAILABLE_STATUS) {
    response = await sendUpstream(context, runtime, {
      method: "GET",
      upstreamPath: "/admin/v1/traces",
      query: new URLSearchParams({ limit: "1000" }),
      timeoutMs: REPORT_TIMEOUT_MS,
      lookup: true,
    });
  }
  // Busy or stopped: the page has to know which, to wait or to give up.
  if ([503, 504].includes(response.status)) return { ok: false, response };
  if (response.status !== 200) {
    await response.body?.cancel();
    return { ok: false, response: unavailableResponse(context) };
  }
  try {
    const raw: unknown = await response.json();
    const parsed = z.array(TraceArchiveRowSchema).safeParse(raw);
    return parsed.success
      ? {
          ok: true,
          rows: parsed.data.filter(
            (row) => row.trace_id.toLowerCase() === traceId.toLowerCase(),
          ),
          cut: response.headers.get(TRUNCATED_HEADER) === "true",
        }
      : { ok: false, response: unavailableResponse(context) };
  } catch {
    return { ok: false, response: unavailableResponse(context) };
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

/** A link may name only the trace; a wanted request is that one or none. */
function findMatchingTraceRow(
  rows: readonly TraceArchiveRow[],
  requestedArchiveKey: string | undefined,
): TraceArchiveRow | null {
  const match =
    requestedArchiveKey === undefined
      ? rows[0]
      : rows.find((row) => row.archive_key === requestedArchiveKey);
  return match ?? null;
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

  const traceId = parsedTraceId.data;
  const traceRowsResult = await fetchGatewayTraceRows(
    context,
    runtime,
    traceId,
  );
  if (!traceRowsResult.ok) return traceRowsResult.response;

  const { rows } = traceRowsResult;
  const summary = findMatchingTraceRow(rows, requestedArchiveKey);
  const archiveKey = requestedArchiveKey ?? summary?.archive_key ?? null;
  let archiveObject: Record<string, unknown> | null;
  let tempoTrace: Record<string, unknown> | null;
  try {
    [archiveObject, tempoTrace] = await Promise.all([
      readArchivePayload(runtime, archiveKey),
      readTempoPayload(runtime, traceId),
    ]);
  } catch {
    return unavailableResponse(context);
  }

  if (archiveObject === null && tempoTrace === null && rows.length === 0) {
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
      search_cut:
        traceRowsResult.cut && archiveObject === null && summary === null,
    }),
    200,
    PRIVATE_HEADERS,
  );
}
