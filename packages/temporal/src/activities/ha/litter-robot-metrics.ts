import { Context } from "@temporalio/activity";
import { createActivityObservability } from "#activities/activity-observability.ts";
import {
  LitterRobotHomeAssistantClient,
  litterValuesMismatch,
  type LitterRobotClient,
} from "#lib/ha/litter-robot.ts";
import { readHaCredentials } from "#lib/ha/env.ts";
import { recordLitterRobotMetrics } from "#observability/metrics-litter-robot.ts";

const HA_REQUEST_TIMEOUT_MS = 20_000;

const { jsonLog } = createActivityObservability(
  "litter-robot-metrics",
  "litterRobotMetrics",
);

export type LitterRobotMetricsPollResult = {
  homeAssistantUp: boolean;
  whiskerUp: boolean;
  sourceFresh: boolean | null;
  litterHaMismatch: boolean | null;
  errors: string[];
};

let cachedClient: LitterRobotHomeAssistantClient | undefined;
let lastSuccessfulWhiskerFetchAt: string | undefined;

function getClient(): LitterRobotHomeAssistantClient {
  if (cachedClient !== undefined) {
    return cachedClient;
  }
  const { baseUrl, token } = readHaCredentials();
  cachedClient = new LitterRobotHomeAssistantClient(baseUrl, token);
  return cachedClient;
}

function requestSignal(): AbortSignal {
  const timeout = AbortSignal.timeout(HA_REQUEST_TIMEOUT_MS);
  try {
    return AbortSignal.any([timeout, Context.current().cancellationSignal]);
  } catch {
    return timeout;
  }
}

function formatError(area: string, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return `${area}: ${message}`;
}

function settledOrNull<T>(
  result: PromiseSettledResult<T>,
  area: string,
  errors: string[],
): T | null {
  if (result.status === "fulfilled") {
    return result.value;
  }
  errors.push(formatError(area, result.reason));
  return null;
}

export function resetLitterRobotMetricsState(): void {
  cachedClient = undefined;
  lastSuccessfulWhiskerFetchAt = undefined;
}

export async function pollLitterRobotMetricsWithClient(
  client: LitterRobotClient,
  options: { now?: Date; signal?: AbortSignal } = {},
): Promise<LitterRobotMetricsPollResult> {
  const now = options.now ?? new Date();
  const signal = options.signal ?? requestSignal();
  const errors: string[] = [];

  const [statesResult, litterResult] = await Promise.allSettled([
    client.getStates({ signal }),
    client.getLitterRobot(now, { signal }),
  ]);

  const states = settledOrNull(statesResult, "Home Assistant states", errors);
  const litterRobot = settledOrNull(
    litterResult,
    "Whisker diagnostics",
    errors,
  );

  if (litterRobot !== null) {
    lastSuccessfulWhiskerFetchAt = litterRobot.diagnosticsFetchedAt;
  }

  const litterHaMismatch =
    states === null || litterRobot === null
      ? null
      : litterValuesMismatch(states, litterRobot);

  const homeAssistantUp = states !== null;
  const whiskerUp = litterRobot !== null;
  const sourceFresh = litterRobot?.sourceFresh ?? null;

  recordLitterRobotMetrics(
    {
      sourceUp: { homeAssistant: homeAssistantUp, whisker: whiskerUp },
      litterRobot,
      litterHaMismatch,
    },
    lastSuccessfulWhiskerFetchAt,
  );

  const level =
    litterHaMismatch === true || sourceFresh === false || errors.length > 0
      ? "warning"
      : "info";

  jsonLog(level, "Polled Litter-Robot 5 metrics", {
    homeAssistantUp,
    whiskerUp,
    sourceFresh,
    faulted: litterRobot?.faulted ?? null,
    hopperHealth: litterRobot?.hopperHealth ?? null,
    litterHaMismatch,
    errorCount: errors.length,
  });

  return {
    homeAssistantUp,
    whiskerUp,
    sourceFresh,
    litterHaMismatch,
    errors,
  };
}

export type LitterRobotMetricsActivities = typeof litterRobotMetricsActivities;

export const litterRobotMetricsActivities = {
  async pollLitterRobotMetrics(): Promise<LitterRobotMetricsPollResult> {
    return pollLitterRobotMetricsWithClient(getClient());
  },
};
