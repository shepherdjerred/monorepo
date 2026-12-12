import { z } from "zod";
import {
  catchupTimestampMicros,
  type CatchupRange,
} from "./posthog-catchup.ts";
import type { FetchLike } from "./posthog-catchup-fetch.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const ResponseSchema = z.object({
  columns: z.array(z.string()),
  results: z.array(z.array(z.unknown())),
});
const RunSchema = z.tuple([
  z.string().regex(UUID),
  z.string().regex(UUID),
  z.string(),
  z.string(),
  z.literal("Completed"),
  z.number().int().nonnegative(),
]);
const DemandSchema = z.tuple([
  z.string().regex(UUID),
  z.literal("events"),
  z.null(),
  z.literal(0),
  z.null(),
]);

function metadataTimestampMicros(value: string): bigint {
  const match =
    /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.0+)?(?:Z|[+-]\d{2}:\d{2})$/u.exec(
      value,
    );
  if (match?.[1] === undefined) throw new Error("invalid metadata timestamp");
  const local = new Date(`${match[1]}.000Z`);
  const instant = Date.parse(value);
  if (
    !Number.isFinite(local.getTime()) ||
    local.toISOString().slice(0, 19) !== match[1] ||
    !Number.isFinite(instant)
  )
    throw new Error("invalid metadata timestamp");
  return BigInt(instant) * 1000n;
}

async function queryOne(options: {
  readonly projectId: number;
  readonly apiKey: string;
  readonly query: string;
  readonly columns: readonly string[];
  readonly fetchFn: FetchLike;
}): Promise<unknown[]> {
  let response: Response;
  try {
    response = await options.fetchFn(
      `https://us.posthog.com/api/projects/${String(options.projectId)}/query/`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${options.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          query: { kind: "HogQLQuery", query: options.query },
        }),
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      },
    );
  } catch {
    throw new Error("PostHog export provenance request failed");
  }
  if (!response.ok)
    throw new Error(
      `PostHog export provenance request failed with HTTP ${String(response.status)}`,
    );
  try {
    const result = ResponseSchema.parse(await response.json());
    if (
      JSON.stringify(result.columns) !== JSON.stringify(options.columns) ||
      result.results.length !== 1
    )
      throw new Error("invalid provenance result");
    const row = result.results[0];
    if (row === undefined) throw new Error("missing provenance row");
    return row;
  } catch {
    throw new Error("invalid PostHog export provenance response");
  }
}

/** Verify export request metadata; this does not prove that late arrivals stopped. */
export async function verifyPosthogExportScope(options: {
  readonly runId: string;
  readonly projectId: number;
  readonly apiKey: string;
  readonly range: CatchupRange;
  readonly recordsCompleted: number;
  readonly fetchFn?: FetchLike | undefined;
}): Promise<void> {
  const { runId, projectId, apiKey, range, recordsCompleted } = options;
  const start = catchupTimestampMicros(range.start);
  const end = catchupTimestampMicros(range.end);
  if (
    !UUID.test(runId) ||
    !Number.isSafeInteger(projectId) ||
    projectId <= 0 ||
    apiKey.trim() === "" ||
    start < 0n ||
    start >= end ||
    start % 1_000_000n !== 0n ||
    end % 1_000_000n !== 0n ||
    !Number.isSafeInteger(recordsCompleted) ||
    recordsCompleted < 0
  )
    throw new Error("invalid export provenance request");
  const common = { projectId, apiKey, fetchFn: options.fetchFn ?? fetch };
  const run = RunSchema.safeParse(
    await queryOne({
      ...common,
      columns: [
        "id",
        "batch_export_on_demand_id",
        "data_interval_start",
        "data_interval_end",
        "status",
        "records_completed",
      ],
      query: `SELECT id, batch_export_on_demand_id, data_interval_start, data_interval_end, status, records_completed FROM system.batch_export_runs WHERE id = '${runId}'`,
    }),
  );
  if (!run.success) throw new Error("export run metadata does not prove scope");
  const [id, onDemandId, startAt, endAt, , count] = run.data;
  if (
    id !== runId ||
    count !== recordsCompleted ||
    metadataTimestampMicros(startAt) !== start ||
    metadataTimestampMicros(endAt) !== end
  )
    throw new Error("export run metadata does not match requested scope");
  const demand = DemandSchema.safeParse(
    await queryOne({
      ...common,
      columns: ["id", "model", "filters", "deleted", "source_id"],
      query: `SELECT id, model, filters, deleted, source_id FROM system.batch_export_on_demands WHERE id = '${onDemandId}'`,
    }),
  );
  if (!demand.success || demand.data[0] !== onDemandId)
    throw new Error(
      "export source metadata does not prove an unfiltered events export",
    );
}
