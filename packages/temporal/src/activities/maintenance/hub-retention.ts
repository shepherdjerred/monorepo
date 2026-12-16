import { ApplicationFailure } from "@temporalio/common";
import { z } from "zod";

const DEFAULT_HUB_URL =
  "http://alert-dashboard-alert-dashboard-service.alert-dashboard:7341";

const RetentionPurgeResultSchema = z.object({
  webhookDeliveries: z.number().int().nonnegative(),
  snapshotRuns: z.number().int().nonnegative(),
});

export type HubRetentionPurgeResult = z.infer<
  typeof RetentionPurgeResultSchema
>;

export async function purgeHubRetention(options?: {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetchFn?: typeof fetch;
}): Promise<HubRetentionPurgeResult> {
  const env = options?.env ?? Bun.env;
  const fetchFn = options?.fetchFn ?? fetch;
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
  const response = await fetchFn(`${baseUrl}/internal/v1/retention/purge`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 401 || response.status === 403) {
    throw ApplicationFailure.nonRetryable(
      `Hub retention purge rejected credentials (${String(response.status)})`,
      "HubRetentionAuthError",
    );
  }
  if (!response.ok) {
    throw new Error(
      `Hub retention purge failed with HTTP ${String(response.status)}`,
    );
  }
  const body: unknown = await response.json();
  return RetentionPurgeResultSchema.parse(body);
}

export const hubRetentionActivities = { purgeHubRetention };
export type HubRetentionActivities = typeof hubRetentionActivities;
