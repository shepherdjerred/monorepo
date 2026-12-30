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

export const OrangeCategorizationSummarySchema = z.object({
  skippedByFlag: z.boolean(),
  skippedByBudget: z.boolean(),
  skippedByBackoff: z.boolean().optional(),
  customPausedByBudget: z.boolean(),
  scannedStories: NonNegativeIntSchema,
  enrichedStories: NonNegativeIntSchema,
  evaluatedStories: NonNegativeIntSchema,
  scoresWritten: NonNegativeIntSchema,
  estimatedUsd: z.number().nonnegative(),
});

export type OrangeCategorizationSummary = z.infer<
  typeof OrangeCategorizationSummarySchema
>;

export type OrangeRankSnapshotRunSummary = OrangeRankSnapshotSummary & {
  readonly categorization?: OrangeCategorizationSummary | undefined;
  readonly categorizationError?: string | undefined;
};

const TrpcSnapshotResponseSchema = z.object({
  result: z.object({
    data: OrangeRankSnapshotSummarySchema,
  }),
});

const TrpcCategorizationResponseSchema = z.object({
  result: z.object({
    data: OrangeCategorizationSummarySchema,
  }),
});

export type OrangeMaintenanceActivities = {
  triggerOrangeRankSnapshot: () => Promise<OrangeRankSnapshotRunSummary>;
};

export type OrangeHttpFetcher = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type TriggerOrangeRankSnapshotDeps = {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly fetchImpl?: OrangeHttpFetcher | undefined;
  readonly warn?: ((message: string) => void) | undefined;
};

const SNAPSHOT_TIMEOUT_MS = 60_000;
const CATEGORIZATION_TIMEOUT_MS = 120_000;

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

async function postOrangeInternalProcedure<T>(input: {
  readonly baseUrl: string;
  readonly machineToken: string;
  readonly procedure: "snapshot.run" | "categorization.run";
  readonly timeoutMs: number;
  readonly schema: z.ZodType<{ readonly result: { readonly data: T } }>;
  readonly fetchImpl: OrangeHttpFetcher;
}): Promise<T> {
  const response = await input.fetchImpl(
    `${input.baseUrl}/internal/trpc/${input.procedure}`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${input.machineToken}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: "{}",
      signal: AbortSignal.timeout(input.timeoutMs),
    },
  );

  if (!response.ok) {
    const text = await response.text();
    const body = text.slice(0, 200);
    throw new Error(
      `orange ${input.procedure} returned HTTP ${String(response.status)}: ${body}`,
    );
  }

  const envelope = input.schema.parse(await response.json());
  return envelope.result.data;
}

export async function triggerOrangeRankSnapshotWithDeps(
  deps: TriggerOrangeRankSnapshotDeps = {},
): Promise<OrangeRankSnapshotRunSummary> {
  const env = deps.env ?? Bun.env;
  const fetchImpl: OrangeHttpFetcher = deps.fetchImpl ?? fetch;
  const warn =
    deps.warn ??
    ((message: string) => {
      console.warn(message);
    });
  const baseUrl = requireTrimmedEnv(env, "ORANGE_INTERNAL_URL").replace(
    /\/+$/u,
    "",
  );
  const machineToken = requireTrimmedEnv(env, "ORANGE_MACHINE_TOKEN");

  const snapshot = await postOrangeInternalProcedure({
    baseUrl,
    machineToken,
    procedure: "snapshot.run",
    timeoutMs: SNAPSHOT_TIMEOUT_MS,
    schema: TrpcSnapshotResponseSchema,
    fetchImpl,
  });

  try {
    const categorization = await postOrangeInternalProcedure({
      baseUrl,
      machineToken,
      procedure: "categorization.run",
      timeoutMs: CATEGORIZATION_TIMEOUT_MS,
      schema: TrpcCategorizationResponseSchema,
      fetchImpl,
    });
    return { ...snapshot, categorization };
  } catch (error: unknown) {
    const categorizationError =
      error instanceof Error ? error.message : String(error);
    warn(
      `[orange-rank-snapshot] categorization.run failed (isolated from rank snapshot): ${categorizationError}`,
    );
    return { ...snapshot, categorizationError };
  }
}

export const orangeActivities: OrangeMaintenanceActivities = {
  triggerOrangeRankSnapshot: () => triggerOrangeRankSnapshotWithDeps(),
};
