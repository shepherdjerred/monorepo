import type { ArchiveFacetsSummary } from "@shepherdjerred/llm-observability/archive-index";
import {
  LlmArchiveIngestRequestSchema,
  LlmArchiveIngestResponseSchema,
  LlmArchiveWatermarksResponseSchema,
  traceRangeDurationMs,
  TracesSearchQuerySchema,
  type ArchivedSpanIndexRow,
  type LlmArchiveIngestRequest,
  type LlmArchiveIngestResponse,
  type LlmArchiveWatermarksResponse,
  type TraceListItem,
  type TracesSearchQuery,
  type TracesSearchResponse,
} from "@shepherdjerred/llm-observability/llm-traces";

import { Prisma, type PrismaClient } from "#generated/prisma/client/index.js";
import {
  buildSearchConditions,
  facetColumnSql,
  FacetValueRowSchema,
  mapSpanModel,
  mapTraceModel,
  paginateTraceSearchRows,
  recomputeTraceRollup,
  toSpanWriteFields,
  type FacetColumn,
} from "#infrastructure/postgres-trace-archive-sql";
import { systemClock } from "#shared/time";
import type { TraceArchiveStore } from "#shared/trace-archive-store";

export class PostgresLlmTraceArchiveStore implements TraceArchiveStore {
  readonly #prisma: PrismaClient;
  readonly #ownsClient: boolean;
  #closed = false;

  constructor(
    prisma: PrismaClient,
    options?: { readonly ownsClient?: boolean | undefined },
  ) {
    this.#prisma = prisma;
    this.#ownsClient = options?.ownsClient ?? false;
  }

  async ping(): Promise<boolean> {
    if (this.#closed) return false;
    try {
      await this.#prisma.$queryRaw`SELECT 1`;
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    if (!this.#closed) {
      this.#closed = true;
      if (this.#ownsClient) {
        await this.#prisma.$disconnect();
      }
    }
  }

  async ingest(
    rawRequest: LlmArchiveIngestRequest,
  ): Promise<LlmArchiveIngestResponse> {
    const request = LlmArchiveIngestRequestSchema.parse(rawRequest);
    return this.#prisma.$transaction(async (tx) => {
      const touchedTraceIds = new Set<string>();
      await this.#upsertSpanRows(tx, request.rows, touchedTraceIds);
      const prunedSpans = await this.#pruneExpiredSpans(
        tx,
        request.retentionCutoffMs,
        touchedTraceIds,
      );

      for (const traceId of touchedTraceIds) {
        const spanModels = await tx.archivedSpan.findMany({
          where: { traceId },
          orderBy: [{ capturedAtMs: "asc" }, { spanId: "asc" }],
        });
        await recomputeTraceRollup(
          tx,
          traceId,
          spanModels.map((row) => mapSpanModel(row)),
        );
      }

      await this.#upsertWatermarks(tx, request.watermarks);

      return LlmArchiveIngestResponseSchema.parse({
        upsertedSpans: request.rows.length,
        updatedTraces: touchedTraceIds.size,
        prunedSpans,
      });
    });
  }

  async #upsertSpanRows(
    tx: Prisma.TransactionClient,
    rows: readonly ArchivedSpanIndexRow[],
    touchedTraceIds: Set<string>,
  ): Promise<void> {
    if (rows.length === 0) return;

    const existingRows = await tx.archivedSpan.findMany({
      where: { s3Key: { in: rows.map((row) => row.s3Key) } },
      select: { s3Key: true, traceId: true },
    });
    for (const previous of existingRows) {
      touchedTraceIds.add(previous.traceId);
    }

    for (const row of rows) {
      const data = toSpanWriteFields(row);
      await tx.archivedSpan.upsert({
        where: { s3Key: row.s3Key },
        create: { s3Key: row.s3Key, ...data },
        update: data,
      });
      touchedTraceIds.add(row.traceId);
    }
  }

  async #pruneExpiredSpans(
    tx: Prisma.TransactionClient,
    retentionCutoffMs: number | undefined,
    touchedTraceIds: Set<string>,
  ): Promise<number> {
    if (retentionCutoffMs === undefined) return 0;
    const cutoff = BigInt(retentionCutoffMs);
    const expiredTraces = await tx.archivedSpan.findMany({
      where: { capturedAtMs: { lt: cutoff } },
      select: { traceId: true },
      distinct: ["traceId"],
    });
    for (const row of expiredTraces) {
      touchedTraceIds.add(row.traceId);
    }
    const deleted = await tx.archivedSpan.deleteMany({
      where: { capturedAtMs: { lt: cutoff } },
    });
    return deleted.count;
  }

  async #upsertWatermarks(
    tx: Prisma.TransactionClient,
    watermarks: LlmArchiveIngestRequest["watermarks"],
  ): Promise<void> {
    for (const wm of watermarks) {
      await tx.$executeRaw`
        INSERT INTO "archive_watermarks" ("prefix", "last_date_key", "updated_at_ms")
        VALUES (${wm.prefix}, ${wm.lastDateKey}, ${BigInt(wm.updatedAtMs)})
        ON CONFLICT ("prefix") DO UPDATE SET
          "last_date_key" = CASE
            WHEN EXCLUDED."last_date_key" > "archive_watermarks"."last_date_key"
              THEN EXCLUDED."last_date_key"
            ELSE "archive_watermarks"."last_date_key"
          END,
          "updated_at_ms" = GREATEST("archive_watermarks"."updated_at_ms", EXCLUDED."updated_at_ms")
      `;
    }
  }

  async watermarks(): Promise<LlmArchiveWatermarksResponse> {
    const [rawWatermarks, totalSpans, totalTraces] = await Promise.all([
      this.#prisma.archiveWatermark.findMany({ orderBy: { prefix: "asc" } }),
      this.#prisma.archivedSpan.count(),
      this.#prisma.archivedTrace.count(),
    ]);
    return LlmArchiveWatermarksResponseSchema.parse({
      watermarks: rawWatermarks.map((wm) => ({
        prefix: wm.prefix,
        lastDateKey: wm.lastDateKey,
        updatedAtMs: Number(wm.updatedAtMs),
      })),
      totalSpans,
      totalTraces,
    });
  }

  async searchTraces(
    rawQuery: TracesSearchQuery,
    nowMs = systemClock.now().epochMilliseconds,
  ): Promise<TracesSearchResponse> {
    const query = TracesSearchQuerySchema.parse(rawQuery);
    const cutoffMs = BigInt(
      Math.max(0, nowMs - traceRangeDurationMs(query.range)),
    );
    const conditions = buildSearchConditions(query, cutoffMs);
    const whereClause = Prisma.join(conditions, " AND ");
    const limitPlusOne = query.limit + 1;

    const rawRows = await this.#prisma.$queryRaw<unknown[]>(Prisma.sql`
      SELECT
        "trace_id",
        "started_at_ms",
        "ended_at_ms",
        "span_count",
        "error_count",
        "primary_service",
        "primary_provider",
        "primary_call_site",
        "primary_model",
        "services",
        "providers",
        "call_sites",
        "models",
        "input_tokens",
        "output_tokens",
        "cache_read_tokens",
        "cache_creation_tokens",
        "has_tool_io",
        "bytes_compressed",
        "bytes_uncompressed"
      FROM "archived_traces"
      WHERE ${whereClause}
      ORDER BY "started_at_ms" DESC, "trace_id" COLLATE "C" DESC
      LIMIT ${limitPlusOne}
    `);

    return paginateTraceSearchRows(rawRows, query);
  }

  async facets(fromMs?: number, toMs?: number): Promise<ArchiveFacetsSummary> {
    const [indexedTraces, indexedSpans, latestAgg] = await Promise.all([
      this.#prisma.archivedTrace.count(),
      this.#prisma.archivedSpan.count(),
      this.#prisma.archiveWatermark.aggregate({
        _max: { updatedAtMs: true },
      }),
    ]);

    const latestWatermarkUpdatedAtMs =
      latestAgg._max.updatedAtMs === null
        ? null
        : Number(latestAgg._max.updatedAtMs);

    const whereConditions: Prisma.Sql[] = [];
    if (fromMs !== undefined) {
      whereConditions.push(Prisma.sql`"started_at_ms" >= ${BigInt(fromMs)}`);
    }
    if (toMs !== undefined) {
      whereConditions.push(Prisma.sql`"started_at_ms" <= ${BigInt(toMs)}`);
    }
    const whereSql =
      whereConditions.length === 0
        ? Prisma.empty
        : Prisma.sql`WHERE ${Prisma.join(whereConditions, " AND ")}`;

    const distinctValues = async (column: FacetColumn): Promise<string[]> => {
      const col = facetColumnSql(column);
      const rows = await this.#prisma.$queryRaw<unknown[]>(Prisma.sql`
        SELECT DISTINCT elem COLLATE "C" AS val
        FROM "archived_traces", unnest(${col}) AS elem
        ${whereSql}
        ORDER BY elem COLLATE "C" ASC
      `);
      return rows.map((row) => FacetValueRowSchema.parse(row).val);
    };

    const [services, workloads, providers, models] = await Promise.all([
      distinctValues("services"),
      distinctValues("call_sites"),
      distinctValues("providers"),
      distinctValues("models"),
    ]);

    return {
      indexedTraces,
      indexedSpans,
      latestWatermarkUpdatedAtMs,
      services,
      workloads,
      providers,
      models,
    };
  }

  async spansForTrace(traceId: string): Promise<ArchivedSpanIndexRow[]> {
    const rows = await this.#prisma.archivedSpan.findMany({
      where: { traceId },
      orderBy: [{ capturedAtMs: "asc" }, { spanId: "asc" }],
    });
    return rows.map((row) => mapSpanModel(row));
  }

  async summariesByTraceIds(
    traceIds: readonly string[],
  ): Promise<ReadonlyMap<string, TraceListItem>> {
    const result = new Map<string, TraceListItem>();
    if (traceIds.length === 0) return result;
    const uniqueIds = [...new Set(traceIds)];
    const chunkSize = 400;
    for (let offset = 0; offset < uniqueIds.length; offset += chunkSize) {
      const chunk = uniqueIds.slice(offset, offset + chunkSize);
      const rows = await this.#prisma.archivedTrace.findMany({
        where: { traceId: { in: chunk } },
      });
      for (const row of rows) {
        const item = mapTraceModel(row);
        result.set(item.traceId, item);
      }
    }
    return result;
  }
}
