import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { ApplicationFailure } from "@temporalio/activity";
import { MockActivityEnvironment } from "@temporalio/testing";
import { IntegrationError } from "@shepherdjerred/media/integrations/http";
import { reportActivityFailure } from "#observability/activity-errors.ts";
import { mediaCall } from "./call.ts";
import { capacityCall } from "./capacity-execution.ts";
import { mediaExecutionCall } from "./execution.ts";
import { mediaNetworkCall, watchCall } from "./watch-execution.ts";

afterEach(() => vi.restoreAllMocks());

const SECRET = "https://provider.example/?api_key=private-key";

/** Run one failing attempt through a wrapper and the reporting interceptor. */
async function attempt(
  call: (work: () => Promise<never>) => Promise<unknown>,
  error: Error,
  attemptNumber = 3,
) {
  const warn = vi.spyOn(console, "warn").mockReturnValue();
  const reports: unknown[][] = [];
  let failure: unknown;
  await new MockActivityEnvironment().run(async () => {
    try {
      await reportActivityFailure(
        {
          activityType: "refreshMediaCatalog",
          attempt: attemptNumber,
          maximumAttempts: 3,
        },
        (...report) => reports.push(report),
        () => call(() => Promise.reject(error)),
      );
    } catch (error_) {
      failure = error_;
    }
  });
  const logs = warn.mock.calls.map(([line]) => String(line));
  return { failure, logs, reports };
}

test.each([
  ["mediaCall", mediaCall, "MediaActivityFailure"],
  [
    "catalog mediaCall",
    (work: () => Promise<never>) => mediaCall(work, "refresh_catalog"),
    "CatalogActivityFailure",
  ],
  ["capacityCall", capacityCall, "CapacityObservationFailure"],
  ["watchCall", watchCall, "WatchObservationFailure"],
  ["mediaNetworkCall", mediaNetworkCall, "MediaNetworkActivityFailure"],
  ["mediaExecutionCall", mediaExecutionCall, "CompensationActivityFailure"],
] as const)(
  "%s logs the class and code of the error it replaces, and reports the error",
  async (_name, call, type) => {
    const error = Object.assign(new RangeError(SECRET), { code: "P2002" });
    const { failure, logs, reports } = await attempt(call, error);

    expect(failure).toBeInstanceOf(ApplicationFailure);
    expect(failure).toMatchObject({ type });
    // History keeps the generic failure: no cause and no diagnosis.
    expect(failure).not.toHaveProperty("cause.message");
    expect(logs).toHaveLength(1);
    expect(JSON.parse(logs[0] ?? "")).toMatchObject({
      level: "warning",
      failureType: type,
      errorClass: "RangeError",
      errorCode: "P2002",
    });
    expect(reports).toEqual([
      [
        error,
        {
          tags: expect.objectContaining({
            attempt: 3,
            reason: "unknown",
            failureType: type,
            errorCode: "P2002",
          }),
          fingerprint: [
            "temporal-activity-failure",
            "refreshMediaCatalog",
            type,
            "P2002",
          ],
        },
      ],
    ]);
    expect(JSON.stringify([logs, failure])).not.toMatch(
      /private-key|provider\.example/u,
    );
  },
);

test("a retryable attempt is logged but not reported", async () => {
  const { logs, reports } = await attempt(mediaCall, new Error(SECRET), 1);
  expect(logs).toHaveLength(1);
  expect(reports).toEqual([]);
});

test("a provider failure keeps its kind and a nested wrapper logs once", async () => {
  const { logs, reports } = await attempt(
    (work) => mediaCall(() => watchCall(work)),
    new IntegrationError("tmdb", "rate-limited", 429, 60),
  );
  expect(logs).toHaveLength(1);
  expect(reports[0]?.[1]).toMatchObject({
    tags: { reason: "rate-limited", errorCode: "rate-limited" },
  });
});

test("mediaExecutionCall classifies CorruptFilePlanError as non-retryable without erasing it to CompensationActivityFailure", async () => {
  const parsed = z.array(z.object({ assetId: z.string() })).safeParse([{}]);
  expect(parsed.success).toBe(false);
  const corruptError = Object.assign(
    new Error("Stored acquisition filePlan failed schema validation", {
      cause: parsed.success ? undefined : parsed.error,
    }),
    { name: "CorruptFilePlanError", reason: "needs_owner_review" },
  );
  const { failure, logs, reports } = await attempt(
    mediaExecutionCall,
    corruptError,
    1,
  );

  expect(failure).toBeInstanceOf(ApplicationFailure);
  expect(failure).toMatchObject({
    type: "CorruptFilePlanError",
    nonRetryable: true,
    details: [{ schemaVersion: 1, code: "corrupt_file_plan" }],
  });
  expect(logs).toHaveLength(1);
  expect(JSON.parse(logs[0] ?? "")).toMatchObject({
    level: "warning",
    failureType: "CorruptFilePlanError",
    errorClass: "CorruptFilePlanError",
    schemaPaths: ["[].assetId"],
  });
  expect(reports).toHaveLength(1);
});
