import { Context, log } from "@temporalio/activity";
import { UpstreamError } from "@shepherdjerred/ops-clients/http.ts";
import { PrometheusClient } from "@shepherdjerred/ops-clients/prometheus.ts";
import { WoodpeckerClient } from "@shepherdjerred/ops-clients/woodpecker.ts";
import {
  CiDashboardSampleSchema,
  CiTimingHistorySchema,
  type CiDashboardSample,
  type CiTimingHistory,
} from "@shepherdjerred/ops-model/ci-dashboard.ts";
import { createHubTrpcClient, extractTrpcHttpStatus } from "#lib/hub-client.ts";
import { collectCiDashboard } from "./collect.ts";
import { collectCiTimingHistory } from "./history.ts";

const PUBLISH_TIMEOUT_MS = 15_000;
const PUBLISH_MAX_ATTEMPTS = 2;
const PUBLISH_RETRY_DELAY_MS = 1000;

function requiredEnvironment(key: string): string {
  const value = Bun.env[key]?.trim();
  if (value === undefined || value === "") {
    throw new Error(`${key} is required for the Hub CI dashboard collector`);
  }
  return value;
}

function runtime() {
  const repoId = Number(requiredEnvironment("WOODPECKER_REPO_ID"));
  if (!Number.isSafeInteger(repoId) || repoId <= 0) {
    throw new Error("WOODPECKER_REPO_ID must be a positive integer");
  }
  return {
    repoId,
    client: new WoodpeckerClient({
      baseUrl: requiredEnvironment("WOODPECKER_URL"),
      token: requiredEnvironment("WOODPECKER_TOKEN"),
      repoId,
    }),
    dashboardUrl: requiredEnvironment("OPS_DASHBOARD_URL"),
    token: requiredEnvironment("OPS_INGEST_TOKEN"),
    signal: Context.current().cancellationSignal,
  };
}

function onFailure(source: string, error: unknown): void {
  // Never log upstream response bodies, raw workflow config, or credentials.
  log.warn("Hub CI dashboard collection source unavailable", {
    source,
    status: error instanceof UpstreamError ? error.status : undefined,
    failure: error instanceof Error ? error.name : "UnknownError",
  });
}

type PublishConfig = {
  dashboardUrl: string;
  token: string;
  signal: AbortSignal;
};

export type PublishFetch = (url: URL, init: RequestInit) => Promise<Response>;

export type PublishOptions = {
  fetchImpl?: PublishFetch;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  maxAttempts?: number;
  retryDelayMs?: number;
};

class NonRetryablePublishError extends Error {}

export type CiPublishTarget =
  | {
      readonly procedure: "ci.ingestSample";
      readonly payload: CiDashboardSample;
    }
  | {
      readonly procedure: "ci.storeTimings";
      readonly payload: CiTimingHistory;
    };

async function publishAttempt(
  config: PublishConfig,
  target: CiPublishTarget,
  options: Required<PublishOptions>,
  attempt: number,
): Promise<void> {
  config.signal.throwIfAborted();
  let lastStatus: number | undefined;
  const hubClient = createHubTrpcClient({
    baseUrl: config.dashboardUrl,
    token: config.token,
    timeoutMs: options.timeoutMs,
    signal: config.signal,
    fetchImpl: async (input, init) => {
      const url =
        input instanceof URL
          ? input
          : new URL(typeof input === "string" ? input : input.url);
      const response = await options.fetchImpl(url, init ?? {});
      lastStatus = response.status;
      return response;
    },
  });
  try {
    await (target.procedure === "ci.ingestSample"
      ? hubClient.ci.ingestSample.mutate(target.payload)
      : hubClient.ci.storeTimings.mutate(target.payload));
    return;
  } catch (error) {
    const status = lastStatus ?? extractTrpcHttpStatus(error);
    if (status !== undefined && status >= 400 && status < 500) {
      throw new NonRetryablePublishError(
        `Hub CI collector tRPC ${target.procedure} returned HTTP ${String(status)}`,
        { cause: error },
      );
    }
    if (config.signal.aborted || attempt >= options.maxAttempts) {
      throw error;
    }
  }
  await options.sleep(options.retryDelayMs);
  config.signal.throwIfAborted();
  await publishAttempt(config, target, options, attempt + 1);
}

export async function publishCiDashboardPayload(
  config: PublishConfig,
  target: CiPublishTarget,
  options: PublishOptions = {},
): Promise<void> {
  const resolved: Required<PublishOptions> = {
    fetchImpl: options.fetchImpl ?? fetch,
    sleep: options.sleep ?? ((ms) => Bun.sleep(ms)),
    timeoutMs: options.timeoutMs ?? PUBLISH_TIMEOUT_MS,
    maxAttempts: options.maxAttempts ?? PUBLISH_MAX_ATTEMPTS,
    retryDelayMs: options.retryDelayMs ?? PUBLISH_RETRY_DELAY_MS,
  };
  await publishAttempt(config, target, resolved, 1);
}

export const opsCiDashboardActivities = {
  async collectAndPublishCiDashboard(): Promise<void> {
    const config = runtime();
    const sample = await collectCiDashboard({
      ...config,
      prometheus: new PrometheusClient({
        baseUrl: requiredEnvironment("PROMETHEUS_URL"),
      }),
      now: new Date(),
      signal: AbortSignal.any([config.signal, AbortSignal.timeout(27_000)]),
      onFailure,
    });
    await publishCiDashboardPayload(config, {
      procedure: "ci.ingestSample",
      payload: CiDashboardSampleSchema.parse(sample),
    });
  },

  async refreshCiDashboardTimings(): Promise<void> {
    const config = runtime();
    const hubClient = createHubTrpcClient({
      baseUrl: config.dashboardUrl,
      token: config.token,
      timeoutMs: 8000,
      signal: config.signal,
    });
    const previous = CiTimingHistorySchema.nullable().parse(
      await hubClient.ci.getTimings.query(),
    );
    const history = await collectCiTimingHistory({
      ...config,
      previous,
      now: new Date(),
      signal: AbortSignal.any([config.signal, AbortSignal.timeout(75_000)]),
      onFailure,
    });
    await publishCiDashboardPayload(config, {
      procedure: "ci.storeTimings",
      payload: CiTimingHistorySchema.parse(history),
    });
  },
};

export type OpsCiDashboardActivities = typeof opsCiDashboardActivities;
