import { Temporal } from "@js-temporal/polyfill";
import {
  MergeStatusSchema,
  MergeTimingSchema,
  type MergeStatus,
  type MergeTiming,
} from "@shepherdjerred/ops-model/merge.ts";
import type { SQL } from "bun";
import { z } from "zod";
import { MergeError } from "#src/domain/scheduler.ts";

type Event = { status: MergeStatus; at: number };
type Attempt = MergeTiming["attempts"][number];

function elapsedCi(status: MergeStatus) {
  if (!status.ci) return null;
  const start = Temporal.Instant.from(status.ci.startedAt).epochMilliseconds;
  const end = Temporal.Instant.from(status.ci.finishedAt).epochMilliseconds;
  return end < start ? null : end - start;
}

function endOfAttempt(events: readonly Event[]) {
  const end = events.find(
    ({ status }) => status.terminal || status.state === "needs-action",
  );
  return end === undefined
    ? null
    : Temporal.Instant.fromEpochMilliseconds(end.at).toString();
}

function phase(status: MergeStatus) {
  switch (status.state) {
    case "queued":
      return status.reason === null ? "queueMs" : "verificationMs";
    case "ready":
      return "queueMs";
    case "checking":
      return "verificationMs";
    case "reconciling":
    case "dispatching":
    case "unknown":
      return "landingMs";
    case "landed":
      return "mainProofMs";
    case "needs-action":
    case "merged":
    case "cancelled":
      return null;
  }
}

/** Intervals partition observed Merge time. Woodpecker can start before
 * submission, so its elapsed time must not be added to these intervals. */
export function attemptTiming(
  events: readonly Event[],
  now: number,
  candidateCount: number,
): Attempt {
  const first = events[0];
  const last = events.at(-1);
  if (!first || !last) throw new Error("Missing merge attempt history");
  const intervals: Pick<Attempt, NonNullable<ReturnType<typeof phase>>> = {
    queueMs: 0,
    verificationMs: 0,
    landingMs: null,
    mainProofMs: null,
  };
  for (const [i, { status, at }] of events.entries()) {
    const key = phase(status);
    if (key === null) continue;
    const elapsed = Math.max(0, (events[i + 1]?.at ?? now) - at);
    intervals[key] = (intervals[key] ?? 0) + elapsed;
  }
  const { status } = last;
  return {
    attempt: status.attempt,
    state: status.state,
    reason: status.reason,
    candidateCount,
    startedAt: Temporal.Instant.fromEpochMilliseconds(first.at).toString(),
    endedAt: endOfAttempt(events),
    ...intervals,
    ciMs: elapsedCi(status),
    tipSha: status.commits.at(-1) ?? null,
    deployMs: null,
  };
}

const EventSchema = z.object({ status: MergeStatusSchema, at: z.int() });
const CountsSchema = z.object({ attempt: z.int(), count: z.int() });

export async function readTiming(sql: SQL, id: string): Promise<MergeTiming> {
  const rows = await sql<unknown[]>`
    SELECT snapshot AS status, floor(extract(epoch FROM recorded_at)*1000)::float8 AS at
    FROM merge_events WHERE batch_id = ${id} ORDER BY revision`;
  if (rows.length === 0) throw new MergeError("Batch not found", 404);
  const counts = await sql<unknown[]>`
    SELECT (member->>'attempt')::integer AS attempt, count(*)::integer AS count
    FROM merge_candidates CROSS JOIN LATERAL jsonb_array_elements(members) member
    WHERE members @> jsonb_build_array(jsonb_build_object('id',${id}::text)) AND member->>'id' = ${id}
    GROUP BY 1`;
  const candidates = new Map(
    counts.map((row) => {
      const value = CountsSchema.parse(row);
      return [value.attempt, value.count];
    }),
  );
  const grouped = Map.groupBy(
    rows.map((row) => EventSchema.parse(row)),
    (event) => event.status.attempt,
  );
  const now = Temporal.Now.instant().epochMilliseconds;
  return MergeTimingSchema.parse({
    id,
    attempts: Array.from(grouped, ([attempt, events]) =>
      attemptTiming(events, now, candidates.get(attempt) ?? 0),
    ),
  });
}
