import { ApplicationFailure } from "@temporalio/common";
import { z } from "zod";

import { createHubTrpcClient, extractTrpcHttpStatus } from "#lib/hub-client.ts";

const DEFAULT_HUB_URL =
  "http://alert-dashboard-alert-dashboard-service.alert-dashboard:7341";

const RetentionPurgeResultSchema = z.object({
  webhookDeliveries: z.number().int().nonnegative(),
  snapshotRuns: z.number().int().nonnegative(),
});

export type HubRetentionPurgeResult = z.infer<
  typeof RetentionPurgeResultSchema
>;

function resolveRetentionConfig(
  env: Readonly<Record<string, string | undefined>>,
): { readonly baseUrl: string; readonly token: string } {
  const token = env["OPS_INGEST_TOKEN"]?.trim();
  if (token === undefined || token === "") {
    throw ApplicationFailure.nonRetryable(
      "OPS_INGEST_TOKEN is required to trigger Hub retention purge",
      "HubRetentionMissingTokenError",
    );
  }
  const configuredUrl = env["OPS_HUB_URL"]?.trim();
  const baseUrl = (
    configuredUrl !== undefined && configuredUrl !== ""
      ? configuredUrl
      : DEFAULT_HUB_URL
  ).replace(/\/+$/u, "");
  return { baseUrl, token };
}

function throwRetentionError(
  error: unknown,
  lastStatus: number | undefined,
): never {
  const status = lastStatus ?? extractTrpcHttpStatus(error);
  if (status === 401 || status === 403) {
    throw ApplicationFailure.nonRetryable(
      `Hub retention purge rejected credentials (${String(status)})`,
      "HubRetentionAuthError",
    );
  }
  throw new Error(
    `Hub retention purge failed with HTTP ${String(status ?? "error")}`,
    { cause: error },
  );
}

export async function purgeHubRetention(options?: {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetchFn?: typeof fetch;
}): Promise<HubRetentionPurgeResult> {
  const { baseUrl, token } = resolveRetentionConfig(options?.env ?? Bun.env);
  const fetchFn = options?.fetchFn ?? fetch;

  let lastStatus: number | undefined;
  const client = createHubTrpcClient({
    baseUrl,
    token,
    timeoutMs: 30_000,
    fetchImpl: async (input, init) => {
      const response = await fetchFn(input, init);
      lastStatus = response.status;
      return response;
    },
  });
  try {
    const result = await client.retention.purge.mutate();
    return RetentionPurgeResultSchema.parse(result);
  } catch (error) {
    throwRetentionError(error, lastStatus);
  }
}

export const hubRetentionActivities = { purgeHubRetention };
export type HubRetentionActivities = typeof hubRetentionActivities;
