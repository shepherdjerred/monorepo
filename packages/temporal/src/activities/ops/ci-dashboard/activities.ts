import { Context, log } from "@temporalio/activity";
import {
  bearer,
  fetchJson,
  UpstreamError,
} from "@shepherdjerred/ops-clients/http.ts";
import { PrometheusClient } from "@shepherdjerred/ops-clients/prometheus.ts";
import { WoodpeckerClient } from "@shepherdjerred/ops-clients/woodpecker.ts";
import {
  CiDashboardSampleSchema,
  CiTimingHistorySchema,
} from "@shepherdjerred/ops-model/ci-dashboard.ts";
import { collectCiDashboard } from "./collect.ts";
import { collectCiTimingHistory } from "./history.ts";

const CI_PATH = "/internal/v1/ops/ci";
const TIMINGS_PATH = "/internal/v1/ops/ci/timings";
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

type PublishAttemptContext = {
  config: PublishConfig;
  url: URL;
  path: string;
  body: string;
  options: Required<PublishOptions>;
};

async function publishAttempt(
  context: PublishAttemptContext,
  attempt: number,
): Promise<void> {
  const { config, url, path, body, options } = context;
  config.signal.throwIfAborted();
  try {
    const response = await options.fetchImpl(url, {
      method: "POST",
      headers: { ...bearer(config.token), "content-type": "application/json" },
      body,
      signal: AbortSignal.any([
        config.signal,
        AbortSignal.timeout(options.timeoutMs),
      ]),
    });
    await response.body?.cancel();
    if (response.ok) {
      return;
    }
    const message = `Hub CI collector POST ${path} returned HTTP ${String(response.status)}`;
    if (response.status < 500) {
      throw new NonRetryablePublishError(message);
    }
    throw new Error(message);
  } catch (error) {
    if (
      error instanceof NonRetryablePublishError ||
      config.signal.aborted ||
      attempt >= options.maxAttempts
    ) {
      throw error;
    }
  }
  await options.sleep(options.retryDelayMs);
  config.signal.throwIfAborted();
  await publishAttempt(context, attempt + 1);
}

export async function publishCiDashboardPayload(
  config: PublishConfig,
  path: string,
  sample: unknown,
  options: PublishOptions = {},
): Promise<void> {
  const resolved: Required<PublishOptions> = {
    fetchImpl: options.fetchImpl ?? fetch,
    sleep: options.sleep ?? ((ms) => Bun.sleep(ms)),
    timeoutMs: options.timeoutMs ?? PUBLISH_TIMEOUT_MS,
    maxAttempts: options.maxAttempts ?? PUBLISH_MAX_ATTEMPTS,
    retryDelayMs: options.retryDelayMs ?? PUBLISH_RETRY_DELAY_MS,
  };
  await publishAttempt(
    {
      config,
      url: new URL(path, config.dashboardUrl),
      path,
      body: JSON.stringify(sample),
      options: resolved,
    },
    1,
  );
}

async function publish(
  config: ReturnType<typeof runtime>,
  path: string,
  sample: unknown,
): Promise<void> {
  await publishCiDashboardPayload(config, path, sample);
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
    await publish(config, CI_PATH, CiDashboardSampleSchema.parse(sample));
  },

  async refreshCiDashboardTimings(): Promise<void> {
    const config = runtime();
    const previous = await fetchJson(
      fetch,
      {
        upstream: "Hub CI timings",
        url: new URL(TIMINGS_PATH, config.dashboardUrl),
        init: { headers: bearer(config.token) },
        signal: config.signal,
        timeoutMs: 8000,
      },
      CiTimingHistorySchema.nullable(),
    );
    const history = await collectCiTimingHistory({
      ...config,
      previous,
      now: new Date(),
      signal: AbortSignal.any([config.signal, AbortSignal.timeout(75_000)]),
      onFailure,
    });
    await publish(config, TIMINGS_PATH, CiTimingHistorySchema.parse(history));
  },
};

export type OpsCiDashboardActivities = typeof opsCiDashboardActivities;
