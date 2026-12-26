import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import { z } from "zod";

const REQUEST_TIMEOUT_MS = 30_000;
/** Leaves Storm Stats free to accept game events between pages. */
const PAUSE_BETWEEN_PAGES_MS = 250;

// Storm Stats owns this contract (`storm-stats/src/shared/staff-retention.ts`).
const PageSchema = z.object({
  mode: z.enum(["off", "report", "delete"]),
  cutoffDay: z.iso.date(),
  expired: z.number().int().nonnegative(),
  kept: z.number().int().nonnegative(),
  deleted: z.number().int().nonnegative(),
  oldest: z.string().nullable(),
  newest: z.string().nullable(),
  nextCursor: z.string().nullable(),
});
/** The cursor stays out: it holds a player id, and heartbeats are readable. */
const ProgressSchema = z.object({
  cutoffDay: z.iso.date(),
  deleted: z.number().int().nonnegative(),
});
type Progress = z.infer<typeof ProgressSchema>;

/**
 * Counts and dates only. `deleted` includes earlier attempts, except a page
 * whose answer was lost. The other counts cover the attempt that finished.
 */
export type StormStaffRetentionResult = Omit<
  z.infer<typeof PageSchema>,
  "nextCursor"
>;

type Dependencies = {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly fetchFn: typeof fetch;
  readonly resumed: unknown;
  readonly heartbeat: (progress: Progress) => void;
  readonly pause: (milliseconds: number) => Promise<unknown>;
  readonly signal?: AbortSignal;
};

function required(env: Dependencies["env"], name: string): string {
  const value = env[name]?.trim();
  if (value === undefined || value === "") {
    throw ApplicationFailure.nonRetryable(
      `${name} is required for Storm staff record retention`,
      "StormStaffRetentionConfigError",
    );
  }
  return value;
}

async function fetchPage(
  deps: Dependencies,
  body: { readonly cutoffDay: string | null; readonly cursor: string | null },
): Promise<z.infer<typeof PageSchema>> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const response = await deps.fetchFn(
    `${required(deps.env, "STORM_STATS_INGEST_URL")}/api/v1/staff-records/retention`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${required(deps.env, "STORM_STATS_INGEST_TOKEN")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal:
        deps.signal === undefined
          ? timeout
          : AbortSignal.any([deps.signal, timeout]),
    },
  );
  if ([400, 401, 403].includes(response.status)) {
    throw ApplicationFailure.nonRetryable(
      `Storm Stats refused the retention request (${String(response.status)})`,
      "StormStaffRetentionRefusedError",
    );
  }
  if (!response.ok) {
    throw new Error(
      `Storm Stats retention failed with HTTP ${String(response.status)}`,
    );
  }
  return PageSchema.parse(await response.json());
}

const earliest = (a: string | null, b: string | null) =>
  a === null || (b !== null && b < a) ? b : a;
const latest = (a: string | null, b: string | null) =>
  a === null || (b !== null && b > a) ? b : a;

export async function sweepStormStaffRecords(
  deps: Dependencies,
): Promise<StormStaffRetentionResult> {
  // A retry keeps the first attempt's cutoff, even past midnight, and starts
  // from the beginning: records already deleted are simply not there.
  const resumed = ProgressSchema.safeParse(deps.resumed);
  let cutoffDay = resumed.success ? resumed.data.cutoffDay : null;
  let deleted = resumed.success ? resumed.data.deleted : 0;
  let expired = 0;
  let kept = 0;
  let oldest: string | null = null;
  let newest: string | null = null;
  let cursor: string | null = null;
  for (;;) {
    const page = await fetchPage(deps, { cutoffDay, cursor });
    ({ cutoffDay, nextCursor: cursor } = page);
    deleted += page.deleted;
    expired += page.expired;
    kept += page.kept;
    oldest = earliest(oldest, page.oldest);
    newest = latest(newest, page.newest);
    deps.heartbeat({ cutoffDay, deleted });
    if (cursor === null) {
      return {
        mode: page.mode,
        cutoffDay,
        expired,
        kept,
        deleted,
        oldest,
        newest,
      };
    }
    await deps.pause(PAUSE_BETWEEN_PAGES_MS);
  }
}

export const stormStaffRetentionActivities = {
  expireStormStaffRecords(): Promise<StormStaffRetentionResult> {
    const context = Context.current();
    return sweepStormStaffRecords({
      env: Bun.env,
      fetchFn: fetch,
      resumed: context.info.heartbeatDetails,
      heartbeat: (progress) => {
        context.heartbeat(progress);
      },
      pause: (milliseconds) => context.sleep(milliseconds),
      signal: context.cancellationSignal,
    });
  },
};
export type StormStaffRetentionActivities =
  typeof stormStaffRetentionActivities;
