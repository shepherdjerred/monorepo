import { expect, test } from "vitest";
import { useScoutScheduledWorkflowHarness } from "#src/workflows/worker-pool.test-fixtures.ts";

// Runs against the time-skipping Temporal test server in the Node workflows CI step.
const harness = useScoutScheduledWorkflowHarness("personal-store");

test("a job runs on the personal store's own queue, and is tried twice", async () => {
  const inputs: unknown[] = [];
  await harness.start({
    runPersonalStoreJob: (input) => {
      inputs.push(input);
      if (inputs.length === 1) throw new Error("bucket down");
    },
  });
  expect(
    await harness.run("scoutPersonalStoreWorkflow", "personal-store-test", {
      kind: "fold",
    }),
  ).toBe("completed");
  const input = { stage: "dev", kind: "fold" };
  expect(inputs).toEqual([input, input]);
}, 60_000);

test("a job that keeps failing ends the run", async () => {
  let calls = 0;
  await harness.start({
    runPersonalStoreJob: () => {
      calls += 1;
      throw new Error("bucket down");
    },
  });
  await expect(
    harness.run("scoutPersonalStoreWorkflow", "personal-store-failing", {
      kind: "sweep",
    }),
  ).rejects.toThrow("Workflow execution failed");
  expect(calls).toBe(2);
}, 60_000);

test("a job that never stops holds up a stop for a few seconds only", async () => {
  const started = Promise.withResolvers<boolean>();
  await harness.start({
    runPersonalStoreJob: async () => {
      started.resolve(true);
      await Promise.withResolvers<boolean>().promise;
    },
  });
  const run = harness.run(
    "scoutPersonalStoreWorkflow",
    "personal-store-stuck",
    {
      kind: "check",
    },
  );
  void Promise.allSettled([run]);
  await started.promise;
  const stopping = performance.now();
  await harness.stop();
  // The teardown after this test also proves that the connection can close.
  expect(performance.now() - stopping).toBeLessThan(10_000);
}, 60_000);
