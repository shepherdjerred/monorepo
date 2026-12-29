import { R2_ANALYTICS_GROUP_LIMIT } from "./edge-queries.ts";

export type R2AnalyticsParams = {
  readonly bucketName?: string | undefined;
  readonly operationLimit?: number | undefined;
  readonly sinceIso: string;
  readonly storageSinceIso?: string | undefined;
  readonly untilIso: string;
};

export function r2AnalyticsVariables(
  accountId: string,
  params: R2AnalyticsParams,
): Record<string, unknown> {
  const baseFilter: Record<string, unknown> = {
    datetime_geq: params.sinceIso,
    datetime_leq: params.untilIso,
    ...(params.bucketName !== undefined && params.bucketName.length > 0
      ? { bucketName: params.bucketName }
      : {}),
  };
  return {
    accountTag: accountId,
    opsLimit: params.operationLimit ?? R2_ANALYTICS_GROUP_LIMIT,
    opsFilter: baseFilter,
    storageFilter: {
      ...baseFilter,
      datetime_geq: params.storageSinceIso ?? params.sinceIso,
    },
    bwFilter: baseFilter,
  };
}
