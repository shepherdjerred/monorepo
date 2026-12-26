import { ApplicationFailure } from "@temporalio/common";
import { z } from "zod";

const TroubledSchema = z
  .object({ at: z.iso.datetime(), reason: z.string() })
  .nullable();
const CountedSchema = z.object({
  troubled: TroubledSchema,
  counted: z.number().int().nonnegative(),
  remaining: z.number().int().nonnegative(),
});
const DaysSchema = z.object({ days: z.array(z.iso.date()) });
const ComparedSchema = z.object({
  matches: z.boolean(),
  troubled: TroubledSchema,
});
const RecountedSchema = z.object({ recounted: z.literal(true) });

/** Longer than Test Engine's own 60-second limit on one database statement. */
const REQUEST_TIMEOUT_MS = 120_000;

type StepOptions = {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetchFn?: (url: string, init: RequestInit) => Promise<Response>;
};

function required(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
): string {
  const value = env[name]?.trim();
  if (value === undefined || value === "") {
    throw ApplicationFailure.nonRetryable(
      `${name} is required for the Test Engine summary backfill`,
      "TestEngineSummariesConfigError",
    );
  }
  return value;
}

async function step<T>(
  name: string,
  body: unknown,
  schema: z.ZodType<T>,
  { env = Bun.env, fetchFn = fetch }: StepOptions = {},
): Promise<T> {
  const url = required(env, "TEST_ENGINE_INGEST_URL").replace(/\/+$/u, "");
  const token = required(env, "TEST_ENGINE_INGEST_TOKEN");
  const response = await fetchFn(`${url}/api/maintenance/summaries/${name}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    const message = `Test Engine ${name} answered HTTP ${String(response.status)}`;
    // Asking again can't fix a bad token, request or missing route.
    if (response.status >= 400 && response.status < 500) {
      throw ApplicationFailure.nonRetryable(
        message,
        "TestEngineSummariesRequestError",
      );
    }
    throw new Error(message);
  }
  return schema.parse(await response.json());
}

export const testEngineSummaryActivities = {
  countTestEngineRuns: (
    request: { readonly limit: number; readonly day?: string | undefined },
    options?: StepOptions,
  ) => step("count-runs", request, CountedSchema, options),
  listTestEngineDays: (options?: StepOptions) =>
    step("list-days", {}, DaysSchema, options),
  compareTestEngineDay: (day: string, options?: StepOptions) =>
    step("compare-day", { day }, ComparedSchema, options),
  recountTestEngineDay: (day: string, options?: StepOptions) =>
    step("recount-day", { day }, RecountedSchema, options),
};
export type TestEngineSummaryActivities = typeof testEngineSummaryActivities;
