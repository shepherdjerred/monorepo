import type { MonarchExportLatestManifest } from "@shepherdjerred/ops-model/monarch/export-manifest.ts";
import { ApplicationFailure } from "@temporalio/common";
import { describe, expect, test, vi } from "vitest";
import {
  monarchExportAuthExpired,
  monarchExportTransactionsTotal,
} from "#observability/metrics-ops-schedules.ts";
import type { MonarchExportPayload } from "./client.ts";
import { MonarchAuthExpiredError, type MonarchSession } from "./session.ts";
import { runMonarchExport } from "./monarch-export.ts";
import {
  MONARCH_AUTH_EXPIRED_ERROR_TYPE,
  buildMonarchExportFailureReport,
  buildMonarchExportReport,
} from "#shared/reports/monarch-export-report.ts";
import type { MonarchExportObjectStore } from "./store.ts";

const SAMPLE_SESSION: MonarchSession = {
  createdAt: "2026-12-22T20:00:00.000Z",
  cookies: [],
  headers: {},
};

const SAMPLE_PAYLOAD: MonarchExportPayload = {
  accounts: [
    {
      id: "acc-1",
      displayName: "Checking",
      currentBalance: 1000,
      displayBalance: 1000,
      isHidden: false,
      isAsset: true,
      includeInNetWorth: true,
    },
  ],
  transactionsCsv:
    "Date,Merchant,Category,Account,Amount\n2026-12-22,Test,Food,Checking,-10.00\n",
  accountBalancesCsv: "Date,Balance,Account\n2026-12-22,1000.00,Checking\n",
  transactionsRows: [
    {
      Date: "2026-12-22",
      Merchant: "Test",
      Category: "Food",
      Account: "Checking",
      Amount: "-10.00",
    },
  ],
  accountBalancesRows: [
    { Date: "2026-12-22", Balance: "1000.00", Account: "Checking" },
  ],
  sessionExpiresAt: 1_803_163_602,
};

function createStubStore(): MonarchExportObjectStore {
  let latest: MonarchExportLatestManifest | undefined;
  return {
    async readLatest() {
      return latest;
    },
    async writeLatest(manifest) {
      latest = manifest;
    },
    putBytes: vi.fn<MonarchExportObjectStore["putBytes"]>(() =>
      Promise.resolve(),
    ),
  };
}

describe("runMonarchExport", () => {
  test("records healthy metrics and produces a clear/changed Hub report on success", async () => {
    let tick = 0;
    const heartbeat = vi.fn<(stage: string) => void>();
    const result = await runMonarchExport({
      loadSession: async () => SAMPLE_SESSION,
      fetchExport: async () => SAMPLE_PAYLOAD,
      createStore: createStubStore,
      now: () => {
        tick += 1;
        return new Date(
          tick === 1 ? "2026-12-22T13:00:00.000Z" : "2026-12-22T13:00:12.000Z",
        );
      },
      onHeartbeat: heartbeat,
    });

    expect(result.status).toBe("snapshotted");
    expect(result.durationSeconds).toBe(12);
    expect(result.transactionCount).toBe(1);
    const authGauge = await monarchExportAuthExpired.get();
    const txGauge = await monarchExportTransactionsTotal.get();
    expect(authGauge.values[0]?.value).toBe(0);
    expect(txGauge.values[0]?.value).toBe(1);

    const report = buildMonarchExportReport(result);
    expect(report.reportType).toBe("monarch-export");
    expect(report.verdict).toBe("changed");
    expect(report.execution).toBe("complete");
  });

  test("converts MonarchAuthExpiredError into non-retryable ApplicationFailure and sets auth_expired metric", async () => {
    let caught: unknown;
    const heartbeat = vi.fn<(stage: string) => void>();
    try {
      await runMonarchExport({
        loadSession: async () => SAMPLE_SESSION,
        fetchExport: async () => {
          throw new MonarchAuthExpiredError("HTTP 401 session expired");
        },
        createStore: createStubStore,
        onHeartbeat: heartbeat,
      });
    } catch (error: unknown) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ApplicationFailure);
    if (caught instanceof ApplicationFailure) {
      expect(caught.nonRetryable).toBe(true);
      expect(caught.type).toBe(MONARCH_AUTH_EXPIRED_ERROR_TYPE);
    }
    const authGauge = await monarchExportAuthExpired.get();
    expect(authGauge.values[0]?.value).toBe(1);

    const failureReport = buildMonarchExportFailureReport(
      "2026-12-22T13:00:00.000Z",
      "2026-12-22T13:05:00.000Z",
      caught,
    );
    expect(failureReport.verdict).toBe("attention");
    expect(failureReport.evidence[0]?.observedAt).toBe(
      "2026-12-22T13:05:00.000Z",
    );
    expect(failureReport.actions[0]).toContain("login:sync");
  });
});
