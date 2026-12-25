import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import {
  monarchExportAccountsTotal,
  monarchExportAuthExpired,
  monarchExportBalanceRowsTotal,
  monarchExportDurationSeconds,
  monarchExportLastSuccessTimestampSeconds,
  monarchExportSessionExpiresTimestampSeconds,
  monarchExportTransactionsTotal,
} from "#observability/metrics-ops-schedules.ts";
import {
  fetchMonarchExport,
  type FetchLike,
  type MonarchExportPayload,
} from "./client.ts";
import {
  loadMonarchSessionFromEnv,
  MonarchAuthExpiredError,
  type MonarchSession,
} from "./session.ts";
import {
  createS3MonarchExportStore,
  persistMonarchExport,
  type MonarchExportObjectStore,
} from "./store.ts";
import {
  MONARCH_AUTH_EXPIRED_ERROR_TYPE,
  type MonarchExportResult,
} from "#shared/reports/monarch-export-report.ts";

export type MonarchExportDependencies = {
  readonly loadSession?: (() => Promise<MonarchSession>) | undefined;
  readonly fetchExport?:
    | ((input: {
        readonly session: MonarchSession;
        readonly onHeartbeat: (stage: string) => void;
      }) => Promise<MonarchExportPayload>)
    | undefined;
  readonly fetchImpl?: FetchLike | undefined;
  readonly createStore?: (() => MonarchExportObjectStore) | undefined;
  readonly now?: (() => Date) | undefined;
  readonly onHeartbeat?: ((stage: string) => void) | undefined;
};

function defaultHeartbeat(stage: string): void {
  try {
    Context.current().heartbeat(stage);
  } catch {
    // Running outside a Temporal activity context (e.g., unit test or CLI).
  }
}

export async function runMonarchExport(
  dependencies: MonarchExportDependencies = {},
): Promise<MonarchExportResult> {
  const now = dependencies.now ?? (() => new Date());
  const heartbeat = dependencies.onHeartbeat ?? defaultHeartbeat;
  const startedDate = now();
  const startedAt = startedDate.toISOString();

  try {
    heartbeat("load-session");
    const session =
      dependencies.loadSession === undefined
        ? await loadMonarchSessionFromEnv()
        : await dependencies.loadSession();

    const payload =
      dependencies.fetchExport === undefined
        ? await fetchMonarchExport({
            session,
            nowMs: startedDate.getTime(),
            fetchImpl: dependencies.fetchImpl,
            onHeartbeat: heartbeat,
          })
        : await dependencies.fetchExport({ session, onHeartbeat: heartbeat });

    const store =
      dependencies.createStore === undefined
        ? createS3MonarchExportStore()
        : dependencies.createStore();

    const completedDate = now();
    const completedAt = completedDate.toISOString();
    const persisted = await persistMonarchExport({
      store,
      payload,
      exportedAt: completedAt,
      onHeartbeat: heartbeat,
    });

    const durationSeconds = Math.max(
      0,
      (completedDate.getTime() - startedDate.getTime()) / 1000,
    );

    monarchExportAuthExpired.set(0);
    monarchExportLastSuccessTimestampSeconds.set(
      Math.floor(completedDate.getTime() / 1000),
    );
    monarchExportAccountsTotal.set(payload.accounts.length);
    monarchExportTransactionsTotal.set(payload.transactionsRows.length);
    monarchExportBalanceRowsTotal.set(payload.accountBalancesRows.length);
    if (payload.sessionExpiresAt !== null) {
      monarchExportSessionExpiresTimestampSeconds.set(payload.sessionExpiresAt);
    }
    monarchExportDurationSeconds.observe(durationSeconds);

    return {
      startedAt,
      completedAt,
      durationSeconds,
      status: persisted.status,
      snapshotId: persisted.snapshotId,
      contentDigest: persisted.contentDigest,
      accountCount: payload.accounts.length,
      transactionCount: payload.transactionsRows.length,
      balanceRowCount: payload.accountBalancesRows.length,
      totalUploadedBytes: persisted.totalUploadedBytes,
      sessionExpiresAt: payload.sessionExpiresAt,
    };
  } catch (error: unknown) {
    if (error instanceof MonarchAuthExpiredError) {
      monarchExportAuthExpired.set(1);
      throw ApplicationFailure.nonRetryable(
        error.message,
        MONARCH_AUTH_EXPIRED_ERROR_TYPE,
      );
    }
    throw error;
  }
}

export const monarchActivities = {
  runMonarchExport: () => runMonarchExport(),
};

export type MonarchActivities = typeof monarchActivities;
