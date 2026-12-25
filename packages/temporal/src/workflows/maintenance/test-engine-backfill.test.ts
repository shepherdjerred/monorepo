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
function fakeTestEngine(runs: number, differing: readonly string[]) {
  const wrong = new Set(differing);
  const calls: string[] = [];
  let remaining = runs;
  return {
    calls,
    activities: {
      countTestEngineRuns: (limit: number) => {
        const counted = Math.min(limit, remaining);
        remaining -= counted;
        calls.push(`count ${String(counted)}`);
        return Promise.resolve({ counted, remaining });
      },
      listTestEngineDays: () =>
        Promise.resolve({ days: ["2026-12-09", "2026-12-10"] }),
      compareTestEngineDay: (day: string) => {
        calls.push(`compare ${day}`);
        return Promise.resolve({ matches: !wrong.has(day) });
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

  test("counts a differing day again only when asked", async () => {
    const engine = fakeTestEngine(0, ["2026-12-09"]);
    expect(await run(engine, { recountDifferingDays: true })).toEqual({
      runsCounted: 0,
      daysCompared: 2,
      daysRecounted: ["2026-12-09"],
    });
  }, 60_000);
});
