import { appendFile, chmod, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { defaultSnapshotsPath } from "#lib/brim/cache.ts";
import { loadBrimRankingSnapshots } from "#lib/brim/shared.ts";
import { loadToolkitConfig } from "#lib/toolkit-config.ts";
import {
  createOtlpMetricsExporter,
  quotaMetricsFromSnapshots,
} from "./metrics-push.ts";
import {
  startUsageMetricsExport,
  type UsageMetricsExport,
} from "./usage-metrics.ts";
import { handleHistoryApiRequest } from "./api/handler.ts";
import { loadQuotaSnapshots } from "./blocks.ts";
import { ingestCaptureSpool } from "./captures/ingest.ts";
import { CaptureStore } from "./captures/store.ts";
import { createHistorySources } from "./sources.ts";
import { scanHistorySources } from "./scan.ts";
import { targetedMessages } from "./targeted.ts";
import { HistoryIndex } from "./index.ts";
import { defaultHistoryPaths, defaultHistoryRuntimePaths } from "./paths.ts";
import {
  HistoryDaemonStatusSchema,
  HistoryDaemonResponseSchema,
} from "./ipc.ts";
import type { HistoryRuntimePaths } from "./paths.ts";
import type { HistoryDaemonState } from "./ipc.ts";
import type {
  HistorySourceName,
  HistorySourceResult,
  HistorySourceStatus,
} from "./types.ts";

const INTERVAL_SECONDS = 30;

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function logLine(
  runtimePaths: HistoryRuntimePaths,
  message: string,
  extra: Record<string, unknown> = {},
): Promise<void> {
  const day = new Date().toISOString().slice(0, 10);
  const logPath = path.join(runtimePaths.logsDir, `daemon-${day}.log`);
  const line = `${JSON.stringify({ ts: new Date().toISOString(), message, ...extra })}\n`;
  await appendFile(logPath, line, {
    mode: 0o600,
  });
  await chmod(logPath, 0o600);
}

/**
 * Sources that must block a destructive reindex: a failing source with
 * indexed documents would lose them when the schema is dropped, and its
 * cache would then only ever re-emit subsequently changed files. Missing
 * sources (no error) and failing sources with nothing indexed are safe.
 */
export function rebuildBlockers(
  results: readonly HistorySourceResult[],
  statuses: readonly HistorySourceStatus[],
): readonly HistorySourceName[] {
  const indexed = new Map(
    statuses.map((status) => [status.source, status.indexedDocuments]),
  );
  return results
    .filter(
      (result) =>
        result.error !== null && (indexed.get(result.source) ?? 0) > 0,
    )
    .map((result) => result.source);
}

/**
 * Starts the usage metrics push when `historyMetricsPushEnabled` resolves
 * true. Read once at boot; restart the daemon after changing it.
 */
async function startMetricsExportIfEnabled(
  runtimePaths: HistoryRuntimePaths,
): Promise<UsageMetricsExport | null> {
  const config = await loadToolkitConfig();
  const enabled = await config.get("historyMetricsPushEnabled");
  if (!enabled.value) {
    await logLine(runtimePaths, "usage metrics push disabled", {
      source: enabled.source,
    });
    return null;
  }
  const endpoint = await config.get("historyMetricsPushEndpoint");
  const sharedBrim = (await config.value("brimServiceUrl")) !== null;
  await logLine(runtimePaths, "usage metrics push enabled", {
    enabledSource: enabled.source,
    endpoint: endpoint.value,
    endpointSource: endpoint.source,
  });
  return startUsageMetricsExport({
    ledgerPath: runtimePaths.usageExportDb,
    snapshotsPath: defaultSnapshotsPath(),
    ...(sharedBrim
      ? {
          readQuota: async () => {
            const snapshots = await loadBrimRankingSnapshots(
              defaultSnapshotsPath(),
              false,
            );
            return quotaMetricsFromSnapshots(
              snapshots.filter(
                (snapshot) =>
                  snapshot.freshness === undefined ||
                  "current" in snapshot.freshness,
              ),
            );
          },
        }
      : {}),
    exporter: createOtlpMetricsExporter(endpoint.value),
    hostname: os.hostname(),
    log: async (message, extra) => {
      await logLine(runtimePaths, message, extra);
    },
  });
}

export async function runHistoryDaemon(): Promise<void> {
  if (process.platform !== "darwin") {
    throw new Error(
      "The history LaunchAgent daemon is supported only on macOS.",
    );
  }
  const paths = defaultHistoryPaths();
  const runtimePaths = defaultHistoryRuntimePaths();
  await mkdir(runtimePaths.historyDir, { recursive: true, mode: 0o700 });
  await mkdir(runtimePaths.logsDir, { recursive: true, mode: 0o700 });
  await chmod(runtimePaths.historyDir, 0o700);
  await chmod(runtimePaths.logsDir, 0o700);
  await rm(runtimePaths.socket, { force: true });

  const index = await HistoryIndex.open(runtimePaths);
  const captures = await CaptureStore.open(runtimePaths.capturesDb);
  const toolkitConfig = await loadToolkitConfig();
  const captureRetentionDays = await toolkitConfig.value(
    "brimCaptureRetentionDays",
  );
  const metricsExport = await startMetricsExportIfEnabled(runtimePaths);
  const sources = createHistorySources();
  const labels = new Map(sources.map((source) => [source.name, source.label]));
  let lastScanAt: string | null = null;
  let scanning = false;
  let shuttingDown = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let server: {
    stop: (closeActiveConnections?: boolean) => Promise<void>;
  } | null = null;

  // Metrics are a side channel: a failed refresh is logged and retried on
  // the next scan rather than taking down history search.
  const refreshMetrics = async (): Promise<void> => {
    if (metricsExport === null) {
      return;
    }
    try {
      const refresh = await metricsExport.refresh(index, new Date());
      if (refresh.seeded || refresh.newKeys > 0 || refresh.prunedKeys > 0) {
        await logLine(runtimePaths, "usage metrics ledger refreshed", {
          ...refresh,
        });
      }
    } catch (error: unknown) {
      await logLine(runtimePaths, "usage metrics refresh failed", {
        error: getErrorMessage(error),
      });
    }
  };

  // Captures are a side channel too: a broken spool record is logged on
  // every scan until it is fixed, without stopping history ingestion.
  const ingestCaptures = async (): Promise<void> => {
    try {
      const report = await ingestCaptureSpool({
        store: captures,
        spoolDir: runtimePaths.captureSpoolDir,
        retentionDays: captureRetentionDays,
      });
      if (report.segments > 0 || report.prunedCaptures > 0) {
        await logLine(runtimePaths, "captures ingested", { ...report });
      }
    } catch (error: unknown) {
      await logLine(runtimePaths, "capture ingest failed", {
        error: getErrorMessage(error),
      });
    }
  };

  const scan = async (force: boolean): Promise<void> => {
    if (scanning) {
      return;
    }
    scanning = true;
    try {
      const results = await scanHistorySources(sources, paths, force);
      let effectiveForce = force;
      if (force) {
        const blocked = rebuildBlockers(results, index.statuses(labels));
        if (blocked.length > 0) {
          effectiveForce = false;
          await logLine(runtimePaths, "history reindex refused rebuild", {
            reason:
              "sources failing with indexed documents; ingesting without dropping the schema",
            sources: blocked,
          });
        }
      }
      await index.ingest(results, effectiveForce);
      // Caches advance only now that the results are indexed: a dropped
      // scan must re-read the same files next pass.
      for (const source of sources) {
        source.commitScan?.();
      }
      lastScanAt = new Date().toISOString();
      await logLine(runtimePaths, "history scan complete", {
        force: effectiveForce,
        sources: results.map((result) => ({
          source: result.source,
          available: result.available,
          documents: result.sourceIds.length,
          changed: result.complete
            ? result.sourceIds.length
            : result.documents.length,
          error: result.error,
          ...(result.warnings === undefined
            ? {}
            : { warnings: result.warnings }),
        })),
      });
      await refreshMetrics();
      await ingestCaptures();
    } catch (error: unknown) {
      await logLine(runtimePaths, "history scan failed", {
        error: getErrorMessage(error),
      });
      throw error;
    } finally {
      scanning = false;
    }
  };

  await scan(false);

  const state = {
    pid: process.pid,
    startedAt: new Date().toISOString(),
    intervalSeconds: INTERVAL_SECONDS,
    lastScanAt,
  } satisfies HistoryDaemonState;
  await writeFile(runtimePaths.state, JSON.stringify(state, null, 2), {
    mode: 0o600,
  });
  await chmod(runtimePaths.state, 0o600);

  const reindex = async (): Promise<void> => {
    try {
      await scan(true);
    } catch (error: unknown) {
      await logLine(runtimePaths, "history reindex failed", {
        error: getErrorMessage(error),
      });
    }
  };

  const shutdown = async (reason: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    if (timer !== null) {
      clearInterval(timer);
    }
    await logLine(runtimePaths, "history daemon stopping", { reason });
    await server?.stop(true);
    try {
      await metricsExport?.shutdown();
    } catch (error: unknown) {
      await logLine(runtimePaths, "usage metrics shutdown failed", {
        error: getErrorMessage(error),
      });
    }
    index.close();
    captures.close();
    await rm(runtimePaths.socket, { force: true });
    await rm(runtimePaths.state, { force: true });
    process.exit(0);
  };

  server = Bun.serve({
    unix: runtimePaths.socket,
    fetch: async (request): Promise<Response> => {
      try {
        const api = await handleHistoryApiRequest(
          {
            index,
            captures,
            readMessages: targetedMessages,
            now: () => new Date(),
            loadQuotaSnapshots: () =>
              loadQuotaSnapshots(defaultSnapshotsPath()),
          },
          request,
        );
        if (api !== null) {
          return api;
        }
      } catch (error: unknown) {
        await logLine(runtimePaths, "history api request failed", {
          path: new URL(request.url).pathname,
          error: getErrorMessage(error),
        });
        return Response.json(
          { error: getErrorMessage(error) },
          { status: 500 },
        );
      }
      const url = new URL(request.url);
      if (url.pathname === "/status") {
        const status = {
          ...state,
          lastScanAt,
          sources: index.statuses(labels),
        };
        return Response.json(HistoryDaemonStatusSchema.parse(status));
      }
      if (url.pathname === "/reindex") {
        void reindex();
        return Response.json(HistoryDaemonResponseSchema.parse({ ok: true }));
      }
      if (url.pathname === "/shutdown") {
        setTimeout(() => {
          void shutdown("shutdown requested");
        }, 25);
        return Response.json({ ok: true });
      }
      return Response.json({ error: "Not found" }, { status: 404 });
    },
  });
  await chmod(runtimePaths.socket, 0o600);
  const poll = async (): Promise<void> => {
    try {
      await scan(false);
    } catch (error: unknown) {
      await logLine(runtimePaths, "history poll failed", {
        error: getErrorMessage(error),
      });
    }
  };
  timer = setInterval(() => {
    void poll();
  }, INTERVAL_SECONDS * 1000);

  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
  await logLine(runtimePaths, "history daemon listening", {
    socket: runtimePaths.socket,
    intervalSeconds: INTERVAL_SECONDS,
  });
}
