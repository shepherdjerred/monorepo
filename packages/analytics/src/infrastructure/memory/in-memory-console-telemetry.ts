import {
  CONSOLE_LATENCY_ROW_LIMIT,
  CONSOLE_TELEMETRY_RETENTION_DAYS,
  type AnalyticsRepository,
  type ConsoleTelemetryRow,
} from "#infrastructure/repository.ts";
import { DAY_MS, percentile } from "#infrastructure/time-helpers.ts";
import {
  buildRetentionResult,
  type RetentionPruneRequest,
  type RetentionPruneResult,
} from "#shared/retention-contract.ts";

type Rows = [ConsoleTelemetryRow, ...ConsoleTelemetryRow[]];

function durations(rows: Rows, outcome?: string): number[] {
  return rows
    .filter((row) => outcome === undefined || row.outcome === outcome)
    .map((row) => row.durationMs);
}

function groupRows<Row>(
  rows: readonly ConsoleTelemetryRow[],
  keyOf: (row: ConsoleTelemetryRow) => readonly unknown[],
  toRow: (first: ConsoleTelemetryRow, group: Rows) => Row,
) {
  const groups = new Map<string, Rows>();
  for (const row of rows) {
    const key = JSON.stringify(keyOf(row));
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [row]);
    else group.push(row);
  }
  const slowest = (group: Rows) => Math.max(...durations(group));
  return {
    totalGroups: groups.size,
    totalEvents: rows.length,
    rows: [...groups.entries()]
      .toSorted(
        ([keyA, a], [keyB, b]) =>
          slowest(b) - slowest(a) || keyA.localeCompare(keyB),
      )
      .slice(0, CONSOLE_LATENCY_ROW_LIMIT)
      .map(([, group]) => ({
        console: group[0].console,
        route: group[0].route,
        slowestMs: slowest(group),
        capped: group.filter((row) => row.durationCapped).length,
        failed: durations(group, "error").length,
        ...toRow(group[0], group),
      })),
  };
}

export function inMemoryConsoleTelemetry(): Pick<
  AnalyticsRepository,
  | "recordConsoleTelemetry"
  | "getConsoleLatency"
  | "deleteExpiredConsoleTelemetry"
> & {
  readonly pruneConsoleTelemetry: (
    input: RetentionPruneRequest,
    now: Date,
  ) => RetentionPruneResult;
} {
  const store = new Map<string, ConsoleTelemetryRow>();
  return {
    recordConsoleTelemetry: (rows) => {
      const before = store.size;
      for (const row of rows) {
        if (!store.has(row.id)) store.set(row.id, row);
      }
      return Promise.resolve(store.size - before);
    },
    getConsoleLatency: (days, now = new Date()) => {
      const start = new Date(now.getTime() - days * DAY_MS);
      const rows = [...store.values()].filter(
        (row) => row.occurredAt >= start && row.occurredAt <= now,
      );
      return Promise.resolve({
        routes: groupRows(
          rows.filter((row) => row.event === "console_route_view"),
          (row) => [row.console, row.route, row.view, row.deviceType],
          (first, group) => ({
            view: first.view ?? "unknown",
            device: first.deviceType ?? "unknown",
            usable: durations(group, "usable").length,
            p50Ms: percentile(durations(group, "usable"), 0.5),
            p95Ms: percentile(durations(group, "usable"), 0.95),
            abandoned: durations(group, "abandoned").length,
            abandonedP50Ms: percentile(durations(group, "abandoned"), 0.5),
          }),
        ),
        slowCalls: groupRows(
          rows.filter((row) => row.event === "console_api_slow"),
          (row) => [row.console, row.procedure, row.route, row.optional],
          (first, group) => ({
            procedure: first.procedure ?? "unknown",
            optional: first.optional === true,
            calls: group.length,
            p50Ms: percentile(durations(group), 0.5) ?? 0,
            p95Ms: percentile(durations(group), 0.95) ?? 0,
            aborted: durations(group, "aborted").length,
          }),
        ),
      });
    },
    deleteExpiredConsoleTelemetry: (now = new Date()) => {
      const cutoff = now.getTime() - CONSOLE_TELEMETRY_RETENTION_DAYS * DAY_MS;
      const before = store.size;
      for (const row of store.values()) {
        if (row.occurredAt.getTime() < cutoff) store.delete(row.id);
      }
      return Promise.resolve(before - store.size);
    },
    pruneConsoleTelemetry: (input, now) => {
      const retentionDays =
        input.retentionDays ?? CONSOLE_TELEMETRY_RETENTION_DAYS;
      const cutoff = new Date(now.getTime() - retentionDays * DAY_MS);
      const excludedConsoles = new Set(input.excludedConsoles);
      const excludedIds = new Set(input.excludedIds);
      const eligible = [...store.values()]
        .filter(
          (row) =>
            row.occurredAt < cutoff &&
            !excludedConsoles.has(row.console) &&
            !excludedIds.has(row.id),
        )
        .toSorted(
          (a, b) =>
            a.occurredAt.getTime() - b.occurredAt.getTime() ||
            a.id.localeCompare(b.id),
        );
      const batch = eligible.slice(0, input.batchSize);
      const deletedCount = input.dryRun
        ? 0
        : batch.filter((row) => store.delete(row.id)).length;
      return buildRetentionResult({
        target: "console_telemetry",
        dryRun: input.dryRun,
        retentionDays,
        cutoff,
        batchSize: input.batchSize,
        matchedCount: batch.length,
        deletedCount,
        hasMore: eligible.length > input.batchSize,
        ids: batch.map((row) => row.id),
      });
    },
  };
}
