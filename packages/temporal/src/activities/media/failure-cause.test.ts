import { afterEach, expect, test, vi } from "vitest";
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
  "%s logs and reports the class, code and location of the error it replaces",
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
        "Temporal activity failed: refreshMediaCatalog",
        {
          attempt: "3",
          reason: "unknown",
          failureType: type,
          errorClass: "RangeError",
          errorCode: "P2002",
        },
        expect.arrayContaining([
          expect.stringContaining("activities/media/failure-cause.test.ts"),
        ]),
      ],
    ]);
    expect(JSON.stringify([logs, reports, failure])).not.toMatch(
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
    reason: "rate-limited",
    errorClass: "IntegrationError",
    errorCode: "rate-limited",
  });
});
