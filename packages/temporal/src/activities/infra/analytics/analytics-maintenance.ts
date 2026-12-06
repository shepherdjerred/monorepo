import {
  MaintenanceRequestSchema,
  MaintenanceResultSchema,
  type MaintenanceRequest,
} from "@shepherdjerred/analytics/shared/ingest-contract.ts";
import { log } from "#observability/log.ts";
import { recordAnalyticsJobOutcome } from "#observability/metrics-analytics.ts";
import {
  findMissingEnv,
  postAnalyticsInternal,
  readTrimmedEnv,
  redactSecrets,
  type AnalyticsFetch,
} from "./analytics-http.ts";

const JOB_LABEL = "maintenance";
const REQUIRED_ENV_VARS = [
  "ANALYTICS_URL",
  "ANALYTICS_INTERNAL_TOKEN",
] as const;

export const DEFAULT_ANALYTICS_MAINTENANCE_REQUEST: MaintenanceRequest = {
  monthsAhead: 4,
  retentionMonths: 24,
  rollupDays: 3,
};

export type AnalyticsMaintenanceResult =
  | {
      readonly status: "skipped";
      readonly reason: "unconfigured";
      readonly missingEnv: readonly string[];
    }
  | {
      readonly status: "completed";
      readonly partitionsCreated: number;
      readonly partitionsDropped: readonly string[];
      readonly rollupsRefreshed: number;
    };

export type RunAnalyticsMaintenanceDeps = {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly fetchImpl?: AnalyticsFetch | undefined;
  readonly now?: (() => Date) | undefined;
  readonly request?: Partial<MaintenanceRequest> | undefined;
};

export async function runAnalyticsMaintenanceWithDeps(
  deps: RunAnalyticsMaintenanceDeps = {},
): Promise<AnalyticsMaintenanceResult> {
  const env = deps.env ?? Bun.env;
  const fetchImpl: AnalyticsFetch = deps.fetchImpl ?? fetch;
  const now = (deps.now ?? (() => new Date()))();
  const timestampSeconds = now.getTime() / 1000;

  const missingEnv = findMissingEnv(env, REQUIRED_ENV_VARS);
  const analyticsUrl = readTrimmedEnv(env, "ANALYTICS_URL");
  const analyticsInternalToken = readTrimmedEnv(
    env,
    "ANALYTICS_INTERNAL_TOKEN",
  );
  if (
    analyticsUrl === undefined ||
    analyticsInternalToken === undefined ||
    missingEnv.length > 0
  ) {
    recordAnalyticsJobOutcome(JOB_LABEL, "skipped", timestampSeconds);
    log(
      "info",
      "Analytics maintenance skipped because configuration is incomplete",
      {
        module: "analytics.maintenance",
        reason: "unconfigured",
        missingEnv,
      },
    );
    return {
      status: "skipped",
      reason: "unconfigured",
      missingEnv,
    };
  }

  const requestBody = MaintenanceRequestSchema.parse({
    ...DEFAULT_ANALYTICS_MAINTENANCE_REQUEST,
    ...deps.request,
  });

  try {
    const result = await postAnalyticsInternal({
      baseUrl: analyticsUrl,
      path: "/api/v1/internal/maintenance",
      internalToken: analyticsInternalToken,
      body: requestBody,
      responseSchema: MaintenanceResultSchema,
      fetchImpl,
    });

    recordAnalyticsJobOutcome(JOB_LABEL, "succeeded", timestampSeconds);
    log("info", "Analytics partition and rollup maintenance completed", {
      module: "analytics.maintenance",
      partitionsCreated: result.partitionsCreated,
      partitionsDropped: result.partitionsDropped,
      rollupsRefreshed: result.rollupsRefreshed,
    });
    return {
      status: "completed",
      partitionsCreated: result.partitionsCreated,
      partitionsDropped: result.partitionsDropped,
      rollupsRefreshed: result.rollupsRefreshed,
    };
  } catch (error: unknown) {
    recordAnalyticsJobOutcome(JOB_LABEL, "failed", timestampSeconds);
    const rawMessage = error instanceof Error ? error.message : String(error);
    log("error", "Analytics partition and rollup maintenance failed", {
      module: "analytics.maintenance",
      error: redactSecrets(rawMessage, [analyticsInternalToken]),
    });
    throw error;
  }
}

export async function runAnalyticsMaintenance(
  request?: Partial<MaintenanceRequest>,
): Promise<AnalyticsMaintenanceResult> {
  return runAnalyticsMaintenanceWithDeps({ request });
}
