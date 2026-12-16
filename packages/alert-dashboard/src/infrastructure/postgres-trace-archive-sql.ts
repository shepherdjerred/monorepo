import {
  ArchivedSpanIndexRowSchema,
  TraceListItemSchema,
  TracesSearchResponseSchema,
  type ArchivedSpanIndexRow,
  type TraceListItem,
  type TracesSearchQuery,
  type TracesSearchResponse,
} from "@shepherdjerred/llm-observability/llm-traces";
import { z } from "zod";

import {
  Prisma,
  type ArchivedSpan,
  type ArchivedTrace,
} from "#generated/prisma/client/index.js";

export const FacetValueRowSchema = z.object({ val: z.string() });

const ArchivedTraceRawRowSchema = z.object({
  trace_id: z.string(),
  started_at_ms: z.coerce.bigint(),
  ended_at_ms: z.coerce.bigint(),
  span_count: z.coerce.number().int(),
  error_count: z.coerce.number().int(),
  primary_service: z.string(),
  primary_provider: z.string(),
  primary_call_site: z.string(),
  primary_model: z.string().nullable(),
  services: z.array(z.string()),
  providers: z.array(z.string()),
  call_sites: z.array(z.string()),
  models: z.array(z.string()),
  input_tokens: z.coerce.bigint(),
  output_tokens: z.coerce.bigint(),
  cache_read_tokens: z.coerce.bigint(),
  cache_creation_tokens: z.coerce.bigint(),
  has_tool_io: z.boolean(),
  bytes_compressed: z.coerce.bigint(),
  bytes_uncompressed: z.coerce.bigint(),
});

export type FacetColumn = "services" | "call_sites" | "providers" | "models";

export function facetColumnSql(column: FacetColumn): Prisma.Sql {
  switch (column) {
    case "services":
      return Prisma.sql`"services"`;
    case "call_sites":
      return Prisma.sql`"call_sites"`;
    case "providers":
      return Prisma.sql`"providers"`;
    case "models":
      return Prisma.sql`"models"`;
  }
}

function parseCursor(cursor: string): { startedAtMs: bigint; traceId: string } {
  const match = /^(\d+):(.+)$/u.exec(cursor);
  if (match?.[1] === undefined || match[2] === undefined) {
    throw new Error("Invalid trace pagination cursor");
  }
  const startedAtNum = Number(match[1]);
  if (!Number.isSafeInteger(startedAtNum) || startedAtNum < 0) {
    throw new Error("Invalid trace pagination cursor range");
  }
  return { startedAtMs: BigInt(startedAtNum), traceId: match[2] };
}

function escapeSqlLike(term: string): string {
  return term
    .toLowerCase()
    .replaceAll("\\", String.raw`\\`)
    .replaceAll("%", String.raw`\%`)
    .replaceAll("_", String.raw`\_`);
}

export function mapSpanModel(row: ArchivedSpan): ArchivedSpanIndexRow {
  const { capturedAtMs, ...fields } = row;
  return ArchivedSpanIndexRowSchema.parse({
    ...fields,
    capturedAtMs: Number(capturedAtMs),
  });
}

export function toSpanWriteFields(
  row: ArchivedSpanIndexRow,
): Omit<Prisma.ArchivedSpanCreateInput, "s3Key"> {
  const { s3Key: _ignored, capturedAtMs, ...fields } = row;
  return {
    ...fields,
    capturedAtMs: BigInt(capturedAtMs),
  };
}

export function paginateTraceSearchRows(
  rawRows: readonly unknown[],
  query: TracesSearchQuery,
): TracesSearchResponse {
  const mapped = rawRows.map((raw) => mapRawTraceRow(raw));
  const hasMore = mapped.length > query.limit;
  const page = hasMore ? mapped.slice(0, query.limit) : mapped;
  const tail = page.at(-1);
  return TracesSearchResponseSchema.parse({
    source: "archive",
    range: query.range,
    items: page,
    nextCursor:
      hasMore && tail !== undefined
        ? `${String(tail.startedAtMs)}:${tail.traceId}`
        : null,
    truncated: hasMore,
  });
}

function mapTraceFields(fields: {
  traceId: string;
  startedAtMs: number;
  endedAtMs: number;
  spanCount: number;
  errorCount: number;
  primaryService: string;
  primaryCallSite: string;
  callSites: readonly string[];
  providers: readonly string[];
  models: readonly string[];
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  hasToolIo: boolean;
}): TraceListItem {
  const durationMs =
    fields.endedAtMs > fields.startedAtMs
      ? fields.endedAtMs - fields.startedAtMs
      : null;
  return TraceListItemSchema.parse({
    traceId: fields.traceId,
    source: "archive",
    startedAtMs: fields.startedAtMs,
    durationMs,
    spanCount: fields.spanCount,
    errorCount: fields.errorCount,
    service: fields.primaryService,
    environment: null,
    rootSpanName: fields.primaryCallSite,
    workloads: [...fields.callSites],
    providers: [...fields.providers],
    models: [...fields.models],
    subject: null,
    inputTokens: fields.inputTokens,
    outputTokens: fields.outputTokens,
    cachedInputTokens: fields.cacheReadTokens,
    hasToolIo: fields.hasToolIo,
  });
}

export function mapTraceModel(row: ArchivedTrace): TraceListItem {
  return mapTraceFields({
    traceId: row.traceId,
    startedAtMs: Number(row.startedAtMs),
    endedAtMs: Number(row.endedAtMs),
    spanCount: row.spanCount,
    errorCount: row.errorCount,
    primaryService: row.primaryService,
    primaryCallSite: row.primaryCallSite,
    callSites: row.callSites,
    providers: row.providers,
    models: row.models,
    inputTokens: Number(row.inputTokens),
    outputTokens: Number(row.outputTokens),
    cacheReadTokens: Number(row.cacheReadTokens),
    hasToolIo: row.hasToolIo,
  });
}

function mapRawTraceRow(raw: unknown): TraceListItem {
  const row = ArchivedTraceRawRowSchema.parse(raw);
  return mapTraceFields({
    traceId: row.trace_id,
    startedAtMs: Number(row.started_at_ms),
    endedAtMs: Number(row.ended_at_ms),
    spanCount: row.span_count,
    errorCount: row.error_count,
    primaryService: row.primary_service,
    primaryCallSite: row.primary_call_site,
    callSites: row.call_sites,
    providers: row.providers,
    models: row.models,
    inputTokens: Number(row.input_tokens),
    outputTokens: Number(row.output_tokens),
    cacheReadTokens: Number(row.cache_read_tokens),
    hasToolIo: row.has_tool_io,
  });
}

export function buildSearchConditions(
  query: TracesSearchQuery,
  cutoffMs: bigint,
): Prisma.Sql[] {
  const conditions: Prisma.Sql[] = [Prisma.sql`"started_at_ms" >= ${cutoffMs}`];

  if (query.service !== undefined) {
    conditions.push(
      Prisma.sql`("primary_service" = ${query.service} OR ${query.service} = ANY("services"))`,
    );
  }
  if (query.workload !== undefined) {
    conditions.push(
      Prisma.sql`("primary_call_site" = ${query.workload} OR ${query.workload} = ANY("call_sites"))`,
    );
  }
  if (query.provider !== undefined) {
    conditions.push(
      Prisma.sql`("primary_provider" = ${query.provider} OR ${query.provider} = ANY("providers"))`,
    );
  }
  if (query.model !== undefined) {
    conditions.push(
      Prisma.sql`("primary_model" = ${query.model} OR ${query.model} = ANY("models"))`,
    );
  }
  if (query.status === "error") {
    conditions.push(Prisma.sql`"error_count" > 0`);
  } else if (query.status === "ok") {
    conditions.push(Prisma.sql`"error_count" = 0`);
  }
  if (query.q !== undefined) {
    const pattern = `%${escapeSqlLike(query.q)}%`;
    conditions.push(
      Prisma.sql`(
        LOWER("trace_id") LIKE ${pattern} ESCAPE '\\'
        OR EXISTS (SELECT 1 FROM unnest("call_sites") AS elem WHERE LOWER(elem) LIKE ${pattern} ESCAPE '\\')
        OR EXISTS (SELECT 1 FROM unnest("models") AS elem WHERE LOWER(elem) LIKE ${pattern} ESCAPE '\\')
        OR EXISTS (SELECT 1 FROM unnest("services") AS elem WHERE LOWER(elem) LIKE ${pattern} ESCAPE '\\')
      )`,
    );
  }
  if (query.cursor !== undefined) {
    const { startedAtMs, traceId } = parseCursor(query.cursor);
    conditions.push(
      Prisma.sql`("started_at_ms" < ${startedAtMs} OR ("started_at_ms" = ${startedAtMs} AND "trace_id" COLLATE "C" < ${traceId} COLLATE "C"))`,
    );
  }

  return conditions;
}

function sumBigIntField(
  spans: readonly ArchivedSpanIndexRow[],
  pick: (span: ArchivedSpanIndexRow) => number,
): bigint {
  let total = 0n;
  for (const span of spans) {
    total += BigInt(pick(span));
  }
  return total;
}

export async function recomputeTraceRollup(
  tx: Prisma.TransactionClient,
  traceId: string,
  spans: readonly ArchivedSpanIndexRow[],
): Promise<void> {
  const first = spans[0];
  if (first === undefined) {
    await tx.archivedTrace.deleteMany({ where: { traceId } });
    return;
  }

  const timestamps = spans.map((span) => span.capturedAtMs);
  const effectiveModels = spans.flatMap((span) => {
    const model = span.requestModel ?? span.responseModel;
    return model === null ? [] : [model];
  });

  const data = {
    startedAtMs: BigInt(Math.min(...timestamps)),
    endedAtMs: BigInt(Math.max(...timestamps)),
    spanCount: spans.length,
    errorCount: spans.filter((span) => span.finishReason === "error").length,
    primaryService: first.service,
    primaryProvider: first.provider,
    primaryCallSite: first.callSite,
    primaryModel: effectiveModels[0] ?? null,
    services: [...new Set(spans.map((span) => span.service))],
    providers: [...new Set(spans.map((span) => span.provider))],
    callSites: [...new Set(spans.map((span) => span.callSite))],
    models: [...new Set(effectiveModels)],
    inputTokens: sumBigIntField(spans, (span) => span.inputTokens),
    outputTokens: sumBigIntField(spans, (span) => span.outputTokens),
    cacheReadTokens: sumBigIntField(spans, (span) => span.cacheReadTokens),
    cacheCreationTokens: sumBigIntField(
      spans,
      (span) => span.cacheCreationTokens,
    ),
    hasToolIo: spans.some((span) => span.hasToolIo),
    bytesCompressed: sumBigIntField(spans, (span) => span.bytesCompressed),
    bytesUncompressed: sumBigIntField(spans, (span) => span.bytesUncompressed),
  };

  await tx.archivedTrace.upsert({
    where: { traceId },
    create: { traceId, ...data },
    update: data,
  });
}
