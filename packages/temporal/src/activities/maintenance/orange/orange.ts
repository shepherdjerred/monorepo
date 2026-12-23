import { z } from "zod";

const NonNegativeIntSchema = z.number().int().nonnegative();

export const OrangeRankSnapshotSummarySchema = z.object({
  skippedByFlag: z.boolean(),
  fetched: NonNegativeIntSchema,
  upserted: NonNegativeIntSchema,
  frontPageCount: NonNegativeIntSchema,
  backfilled: NonNegativeIntSchema,
});

export type OrangeRankSnapshotSummary = z.infer<
  typeof OrangeRankSnapshotSummarySchema
>;

const TrpcSnapshotResponseSchema = z.object({
  result: z.object({
    data: OrangeRankSnapshotSummarySchema,
  }),
});

export type OrangeMaintenanceActivities = {
  triggerOrangeRankSnapshot: () => Promise<OrangeRankSnapshotSummary>;
};

export type OrangeHttpFetcher = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type TriggerOrangeRankSnapshotDeps = {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly fetchImpl?: OrangeHttpFetcher | undefined;
};

const SNAPSHOT_TIMEOUT_MS = 60_000;

function requireTrimmedEnv(
  env: Readonly<Record<string, string | undefined>>,
  key: "ORANGE_INTERNAL_URL" | "ORANGE_MACHINE_TOKEN",
): string {
  const value = env[key]?.trim();
  if (value === undefined || value.length === 0) {
    throw new Error(`${key} is required for triggerOrangeRankSnapshot`);
  }
  return value;
}

export async function triggerOrangeRankSnapshotWithDeps(
  deps: TriggerOrangeRankSnapshotDeps = {},
): Promise<OrangeRankSnapshotSummary> {
  const env = deps.env ?? Bun.env;
  const fetchImpl: OrangeHttpFetcher = deps.fetchImpl ?? fetch;
  const baseUrl = requireTrimmedEnv(env, "ORANGE_INTERNAL_URL").replace(
    /\/+$/u,
    "",
  );
  const machineToken = requireTrimmedEnv(env, "ORANGE_MACHINE_TOKEN");

  const response = await fetchImpl(`${baseUrl}/internal/trpc/snapshot.run`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${machineToken}`,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: "{}",
    signal: AbortSignal.timeout(SNAPSHOT_TIMEOUT_MS),
  });

  if (!response.ok) {
    const text = await response.text();
    const body = text.slice(0, 200);
    throw new Error(
      `orange snapshot.run returned HTTP ${String(response.status)}: ${body}`,
    );
  }

  const envelope = TrpcSnapshotResponseSchema.parse(await response.json());
  return envelope.result.data;
}

export const orangeActivities: OrangeMaintenanceActivities = {
  triggerOrangeRankSnapshot: () => triggerOrangeRankSnapshotWithDeps(),
};
