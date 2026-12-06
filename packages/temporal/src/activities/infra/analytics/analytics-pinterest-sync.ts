import { PinterestSyncResultSchema } from "@shepherdjerred/analytics/shared/ingest-contract.ts";
import { log } from "#observability/log.ts";
import {
  recordAnalyticsJobOutcome,
  temporalAnalyticsPinterestEntitiesSynced,
  temporalAnalyticsPinterestMetricsSynced,
} from "#observability/metrics-analytics.ts";
import {
  findMissingEnv,
  postAnalyticsInternal,
  readTrimmedEnv,
  redactSecrets,
  type AnalyticsFetch,
} from "./analytics-http.ts";
import {
  DEFAULT_PINTEREST_AD_ACCOUNT_ID,
  PINTEREST_ANALYTICS_WINDOW_DAYS,
  exchangePinterestRefreshToken,
  fetchPinterestWarehouseSnapshot,
} from "./pinterest-client.ts";
import {
  buildPinterestSyncPayload,
  buildRollingDateRange,
} from "./pinterest-mapper.ts";

const JOB_LABEL = "pinterest-sync";
const REQUIRED_ENV_VARS = [
  "ANALYTICS_URL",
  "ANALYTICS_INTERNAL_TOKEN",
  "PINTEREST_CLIENT_ID",
  "PINTEREST_CLIENT_SECRET",
  "PINTEREST_REFRESH_TOKEN",
] as const;

export type AnalyticsPinterestSyncResult =
  | {
      readonly status: "skipped";
      readonly reason: "unconfigured";
      readonly missingEnv: readonly string[];
    }
  | {
      readonly status: "synced";
      readonly adAccountId: string;
      readonly startDate: string;
      readonly endDate: string;
      readonly entitiesUpserted: number;
      readonly metricsUpserted: number;
    };

export type SyncAnalyticsPinterestDeps = {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly fetchImpl?: AnalyticsFetch | undefined;
  readonly now?: (() => Date) | undefined;
  readonly windowDays?: number | undefined;
};

type ResolvedPinterestSyncConfig = {
  readonly analyticsUrl: string;
  readonly analyticsInternalToken: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly refreshToken: string;
  readonly adAccountId: string;
};

function resolvePinterestSyncConfig(
  env: Readonly<Record<string, string | undefined>>,
):
  | { readonly configured: false; readonly missingEnv: readonly string[] }
  | {
      readonly configured: true;
      readonly config: ResolvedPinterestSyncConfig;
    } {
  const missingEnv = findMissingEnv(env, REQUIRED_ENV_VARS);
  const analyticsUrl = readTrimmedEnv(env, "ANALYTICS_URL");
  const analyticsInternalToken = readTrimmedEnv(
    env,
    "ANALYTICS_INTERNAL_TOKEN",
  );
  const clientId = readTrimmedEnv(env, "PINTEREST_CLIENT_ID");
  const clientSecret = readTrimmedEnv(env, "PINTEREST_CLIENT_SECRET");
  const refreshToken = readTrimmedEnv(env, "PINTEREST_REFRESH_TOKEN");

  if (
    analyticsUrl === undefined ||
    analyticsInternalToken === undefined ||
    clientId === undefined ||
    clientSecret === undefined ||
    refreshToken === undefined ||
    missingEnv.length > 0
  ) {
    return { configured: false, missingEnv };
  }

  return {
    configured: true,
    config: {
      analyticsUrl,
      analyticsInternalToken,
      clientId,
      clientSecret,
      refreshToken,
      adAccountId:
        readTrimmedEnv(env, "PINTEREST_AD_ACCOUNT_ID") ??
        DEFAULT_PINTEREST_AD_ACCOUNT_ID,
    },
  };
}

export async function syncAnalyticsPinterestWithDeps(
  deps: SyncAnalyticsPinterestDeps = {},
): Promise<AnalyticsPinterestSyncResult> {
  const env = deps.env ?? Bun.env;
  const fetchImpl: AnalyticsFetch = deps.fetchImpl ?? fetch;
  const now = (deps.now ?? (() => new Date()))();
  const timestampSeconds = now.getTime() / 1000;

  const resolved = resolvePinterestSyncConfig(env);
  if (!resolved.configured) {
    recordAnalyticsJobOutcome(JOB_LABEL, "skipped", timestampSeconds);
    log(
      "info",
      "Analytics Pinterest sync skipped because configuration is incomplete",
      {
        module: "analytics.pinterest-sync",
        reason: "unconfigured",
        missingEnv: [...resolved.missingEnv],
      },
    );
    return {
      status: "skipped",
      reason: "unconfigured",
      missingEnv: resolved.missingEnv,
    };
  }

  const { config } = resolved;
  const secrets = [
    config.analyticsInternalToken,
    config.clientSecret,
    config.refreshToken,
  ];
  const { startDate, endDate } = buildRollingDateRange(
    now,
    deps.windowDays ?? PINTEREST_ANALYTICS_WINDOW_DAYS,
  );

  try {
    const accessToken = await exchangePinterestRefreshToken({
      credentials: {
        clientId: config.clientId,
        clientSecret: config.clientSecret,
        refreshToken: config.refreshToken,
      },
      fetchImpl,
    });
    const allSecrets = [...secrets, accessToken];
    const snapshot = await fetchPinterestWarehouseSnapshot({
      accessToken,
      adAccountId: config.adAccountId,
      startDate,
      endDate,
      fetchImpl,
      secrets: allSecrets,
    });
    const payload = buildPinterestSyncPayload(snapshot);
    const syncResult = await postAnalyticsInternal({
      baseUrl: config.analyticsUrl,
      path: "/api/v1/internal/pinterest-sync",
      internalToken: config.analyticsInternalToken,
      body: payload,
      responseSchema: PinterestSyncResultSchema,
      fetchImpl,
    });

    recordAnalyticsJobOutcome(JOB_LABEL, "succeeded", timestampSeconds);
    temporalAnalyticsPinterestEntitiesSynced.set(syncResult.entitiesUpserted);
    temporalAnalyticsPinterestMetricsSynced.set(syncResult.metricsUpserted);
    log("info", "Analytics Pinterest Ads warehouse sync completed", {
      module: "analytics.pinterest-sync",
      adAccountId: config.adAccountId,
      startDate,
      endDate,
      entitiesUpserted: syncResult.entitiesUpserted,
      metricsUpserted: syncResult.metricsUpserted,
    });

    return {
      status: "synced",
      adAccountId: config.adAccountId,
      startDate,
      endDate,
      entitiesUpserted: syncResult.entitiesUpserted,
      metricsUpserted: syncResult.metricsUpserted,
    };
  } catch (error: unknown) {
    recordAnalyticsJobOutcome(JOB_LABEL, "failed", timestampSeconds);
    const rawMessage = error instanceof Error ? error.message : String(error);
    log("error", "Analytics Pinterest Ads warehouse sync failed", {
      module: "analytics.pinterest-sync",
      adAccountId: config.adAccountId,
      startDate,
      endDate,
      error: redactSecrets(rawMessage, secrets),
    });
    throw error;
  }
}

export async function syncAnalyticsPinterest(): Promise<AnalyticsPinterestSyncResult> {
  return syncAnalyticsPinterestWithDeps();
}
