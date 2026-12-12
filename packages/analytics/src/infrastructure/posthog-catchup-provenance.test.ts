import { describe, expect, test, vi } from "vitest";
import { verifyPosthogExportScope } from "./posthog-catchup-provenance.ts";

const runId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const demandId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const range = { start: "2026-12-08T00:00:00Z", end: "2026-12-09T00:00:00Z" };
const runColumns = [
  "id",
  "batch_export_on_demand_id",
  "data_interval_start",
  "data_interval_end",
  "status",
  "records_completed",
];
const demandColumns = ["id", "model", "filters", "deleted", "source_id"];
const run = [
  runId,
  demandId,
  "2026-12-07T16:00:00-08:00",
  "2026-12-08T16:00:00-08:00",
  "Completed",
  690,
];
const demand = [demandId, "events", null, 0, null];

function responses(runRows: unknown[][], demandRows: unknown[][]) {
  let calls = 0;
  const fetchFn = vi.fn(
    (_input: string | URL | Request, _init?: RequestInit) => {
      calls += 1;
      return Promise.resolve(
        Response.json(
          calls === 1
            ? { columns: runColumns, results: runRows }
            : { columns: demandColumns, results: demandRows },
        ),
      );
    },
  );
  return fetchFn;
}

describe("PostHog export provenance", () => {
  test("verifies the run bounds, receipt count, and unfiltered event model in authenticated metadata", async () => {
    const fetchFn = responses([run], [demand]);
    await verifyPosthogExportScope({
      runId,
      projectId: 1,
      apiKey: "fixture",
      range,
      recordsCompleted: 690,
      fetchFn,
    });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    const first = fetchFn.mock.calls[0]?.[1];
    const second = fetchFn.mock.calls[1]?.[1];
    expect(new Headers(first?.headers).get("authorization")).toBe(
      "Bearer fixture",
    );
    expect(new Headers(second?.headers).get("authorization")).toBe(
      "Bearer fixture",
    );
    expect(first?.redirect).toBe("error");
  });

  test("fails closed for mismatched bounds, count, source, filters, deletion, and malformed metadata", async () => {
    const variants: [unknown[][], unknown[][]][] = [
      [[run], [[demandId, "events", { include: ["x"] }, 0, null]]],
      [[run], [[demandId, "persons", null, 0, null]]],
      [[run], [[demandId, "events", null, 1, null]]],
      [[run], [[demandId, "events", null, 0, "other-source"]]],
      [[[runId, demandId, run[2], run[3], "Running", 690]], [demand]],
      [[[runId, demandId, run[2], run[3], "Completed", 689]], [demand]],
      [
        [[runId, demandId, "2026-12-08T00:00:01Z", run[3], "Completed", 690]],
        [demand],
      ],
      [[], [demand]],
      [[run, run], [demand]],
    ];
    for (const [runs, demands] of variants) {
      await expect(
        verifyPosthogExportScope({
          runId,
          projectId: 1,
          apiKey: "fixture",
          range,
          recordsCompleted: 690,
          fetchFn: responses(runs, demands),
        }),
      ).rejects.toThrow();
    }
  });

  test("rejects injection and fractional bounds before sending a request", async () => {
    const fetchFn = responses([run], [demand]);
    await expect(
      verifyPosthogExportScope({
        runId: "' OR true",
        projectId: 1,
        apiKey: "fixture",
        range,
        recordsCompleted: 690,
        fetchFn,
      }),
    ).rejects.toThrow();
    await expect(
      verifyPosthogExportScope({
        runId,
        projectId: 1,
        apiKey: "fixture",
        range: { ...range, start: "2026-12-08T00:00:00.000001Z" },
        recordsCompleted: 690,
        fetchFn,
      }),
    ).rejects.toThrow();
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
