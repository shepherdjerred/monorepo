import { WorkflowFailedError } from "@temporalio/client";
import { describe, expect, test } from "vitest";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  runWorkflowWithActivityWorker,
  setupWorkflowTestEnvironment,
} from "#workflows/test-support.ts";
import {
  runTestEngineBackfill,
  type TestEngineSummariesInput,
} from "./test-engine-backfill.ts";

const environment = setupWorkflowTestEnvironment();

/** A Test Engine with `runs` uncounted runs and some days that differ. */
function fakeTestEngine(
  runs: number,
  differing: readonly string[],
  troubled: { at: string; reason: string } | null = null,
) {
  const wrong = new Set(differing);
  const calls: string[] = [];
  let remaining = runs;
  return {
    calls,
    activities: {
      countTestEngineRuns: ({
        limit,
        day,
      }: {
        limit: number;
        day?: string;
      }) => {
        const counted = Math.min(limit, remaining);
        remaining -= counted;
        calls.push(
          `count ${String(counted)}${day === undefined ? "" : ` of ${day}`}`,
        );
        return Promise.resolve({ counted, remaining, troubled });
      },
      listTestEngineDays: () =>
        Promise.resolve({ days: ["2026-12-09", "2026-12-10"] }),
      compareTestEngineDay: (day: string) => {
        calls.push(`compare ${day}`);
        return Promise.resolve({ matches: !wrong.has(day), troubled });
      },
      recountTestEngineDay: (day: string) => {
        calls.push(`recount ${day}`);
        wrong.delete(day);
        return Promise.resolve({ recounted: true as const });
      },
    },
  };
}

function run(
  engine: ReturnType<typeof fakeTestEngine>,
  input: TestEngineSummariesInput,
) {
  return runWorkflowWithActivityWorker(environment(), {
    activityTaskQueue: TASK_QUEUES.SCOUT,
    workflowPath: new URL("../index.ts", import.meta.url).pathname,
    activities: engine.activities,
    execute: () =>
      environment().client.workflow.execute(runTestEngineBackfill, {
        args: [input],
        taskQueue: TASK_QUEUES.WORKFLOWS,
        workflowId: `test-engine-summaries-${crypto.randomUUID()}`,
      }),
  });
}

describe("runTestEngineBackfill", () => {
  test("counts every run in steps before it compares any day", async () => {
    const engine = fakeTestEngine(60, []);
    expect(await run(engine, { runsPerStep: 25 })).toEqual({
      runsCounted: 60,
      daysCompared: 2,
      daysRecounted: [],
    });
    expect(engine.calls).toEqual([
      "count 25",
      "count 25",
      "count 10",
      "compare 2026-12-09",
      "compare 2026-12-10",
    ]);
  }, 60_000);

  test("fails and names the days that differ, without changing them", async () => {
    const engine = fakeTestEngine(0, ["2026-12-10"]);
    const failure: unknown = await run(engine, {}).catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(WorkflowFailedError);
    expect(failure).toMatchObject({
      cause: { message: expect.stringContaining("1 of 2 days: 2026-12-10") },
    });
    expect(engine.calls).not.toContain("recount 2026-12-10");
  }, 60_000);

  test("counts and compares only the day it was given", async () => {
    const engine = fakeTestEngine(7, []);
    await run(engine, { day: "2026-12-09" });
    expect(engine.calls).toEqual([
      "count 5 of 2026-12-09",
      "count 2 of 2026-12-09",
      "compare 2026-12-09",
    ]);
  }, 60_000);

  test("stops when an upload failed after it started, not before", async () => {
    const reason = "an upload of 9 results failed after 1.0 seconds";
    const earlier = fakeTestEngine(5, [], {
      at: "2026-01-01T00:00:00.000Z",
      reason,
    });
    expect(await run(earlier, {})).toMatchObject({ runsCounted: 5 });

    const engine = fakeTestEngine(60, [], {
      at: "2999-01-01T00:00:00.000Z",
      reason,
    });
    const failure: unknown = await run(engine, {}).catch(
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({
      cause: { message: expect.stringContaining(reason) },
    });
    expect(engine.calls).toEqual(["count 5"]);
  }, 60_000);

  test("counts a differing day again only when asked", async () => {
    const engine = fakeTestEngine(0, ["2026-12-09"]);
    expect(await run(engine, { recountDifferingDays: true })).toEqual({
      runsCounted: 0,
      daysCompared: 2,
      daysRecounted: ["2026-12-09"],
    });
  }, 60_000);
});
