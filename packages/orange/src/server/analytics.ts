import { createHmac } from "node:crypto";
import {
  createAnalyticsNodeClient,
  type AnalyticsNodeClient,
} from "@shepherdjerred/analytics-client/node";
import type {
  CategorizationCycleSummary,
  SpendStatusDto,
} from "@shepherdjerred/orange/shared/categories.ts";
import type { HnRankSnapshotSummary } from "@shepherdjerred/orange/shared/types.ts";

export type OrangeProxyActionName =
  | "vote"
  | "favorite"
  | "hide"
  | "flag"
  | "vouch"
  | "reply"
  | "edit_comment"
  | "delete_comment"
  | "edit_story"
  | "delete_story"
  | "submit";

export type OrangeServerAnalytics = {
  readonly trackLogin: (
    accountId: string,
    method: "password" | "cookie",
  ) => void;
  readonly trackProxyWrite: (
    accountId: string,
    action: OrangeProxyActionName,
    outcome: "ok" | "error" | "rate_limited" | "circuit_open",
  ) => void;
  readonly trackRankSnapshot: (summary: HnRankSnapshotSummary) => void;
  readonly trackCategorizationCycle: (
    summary: CategorizationCycleSummary,
    spend: SpendStatusDto,
  ) => void;
  readonly flush: () => Promise<void>;
  readonly shutdown: () => Promise<void>;
};

export const NOOP_ORANGE_ANALYTICS: OrangeServerAnalytics = {
  trackLogin: () => {
    /* noop when analytics ingest is unconfigured */
  },
  trackProxyWrite: () => {
    /* noop when analytics ingest is unconfigured */
  },
  trackRankSnapshot: () => {
    /* noop when analytics ingest is unconfigured */
  },
  trackCategorizationCycle: () => {
    /* noop when analytics ingest is unconfigured */
  },
  flush: () => Promise.resolve(),
  shutdown: () => Promise.resolve(),
};

function hashAccountDistinctId(accountId: string, hmacKey: Buffer): string {
  const digest = createHmac("sha256", hmacKey)
    .update(`orange-analytics:${accountId}`, "utf8")
    .digest("hex")
    .slice(0, 24);
  return `orange-acct:${digest}`;
}

export function createOrangeServerAnalytics(options: {
  readonly ingestUrl: string | undefined;
  readonly siteKey: string;
  readonly writeToken: string | undefined;
  readonly hmacKey: Buffer;
  readonly client?: AnalyticsNodeClient | undefined;
}): OrangeServerAnalytics {
  const client =
    options.client ??
    (options.ingestUrl !== undefined && options.writeToken !== undefined
      ? createAnalyticsNodeClient({
          ingestUrl: options.ingestUrl,
          siteKey: options.siteKey,
          writeToken: options.writeToken,
          disableGeoip: true,
          onError: (error) => {
            console.warn(
              JSON.stringify({
                level: "warn",
                service: "orange",
                message: "server_analytics_ingest_failed",
                error: error instanceof Error ? error.message : String(error),
              }),
            );
          },
        })
      : null);

  if (client === null) {
    return NOOP_ORANGE_ANALYTICS;
  }

  return {
    trackLogin(accountId, method) {
      client.capture({
        distinctId: hashAccountDistinctId(accountId, options.hmacKey),
        event: "orange:auth_login",
        properties: { method },
      });
    },
    trackProxyWrite(accountId, action, outcome) {
      const distinctId = hashAccountDistinctId(accountId, options.hmacKey);
      client.capture({
        distinctId,
        event: "orange:proxy_write",
        properties: { action, outcome },
      });
      if (outcome === "circuit_open") {
        client.capture({
          distinctId: "orange-system",
          event: "orange:proxy_circuit_open",
          properties: { action },
        });
      }
    },
    trackRankSnapshot(summary) {
      client.capture({
        distinctId: "orange-system",
        event: "orange:rank_snapshot_completed",
        properties: {
          skipped_by_flag: summary.skippedByFlag,
          fetched: summary.fetched,
          upserted: summary.upserted,
          front_page_count: summary.frontPageCount,
          backfilled: summary.backfilled,
        },
      });
    },
    trackCategorizationCycle(summary, spend) {
      client.capture({
        distinctId: "orange-system",
        event: "orange:categorization_cycle_completed",
        properties: {
          skipped_by_flag: summary.skippedByFlag,
          skipped_by_budget: summary.skippedByBudget,
          skipped_by_backoff: summary.skippedByBackoff,
          scanned: summary.scannedStories,
          enriched: summary.enrichedStories,
          evaluated: summary.evaluatedStories,
          scores_written: summary.scoresWritten,
          cycle_usd: summary.estimatedUsd,
        },
      });
      if (spend.warningActive) {
        client.capture({
          distinctId: "orange-system",
          event: "orange:categorization_budget_warning",
          properties: {
            month: spend.monthKey,
            estimated_usd: spend.estimatedUsd,
            custom_paused: spend.customPaused,
            all_paused: spend.allPaused,
          },
        });
      }
    },
    flush: () => client.flush(),
    shutdown: () => client.shutdown(),
  };
}
