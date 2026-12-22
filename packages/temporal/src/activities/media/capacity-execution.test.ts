import { MockActivityEnvironment } from "@temporalio/testing";
import { expect, test } from "vitest";
import { capacityExecution } from "./capacity-execution.ts";
import { capacityFileActivities } from "./capacity.ts";

function environment(at: number) {
  return new MockActivityEnvironment({
    scheduledTimestampMs: at,
    currentAttemptScheduledTimestampMs: at,
    scheduleToCloseTimeoutMs: 55_000,
    startToCloseTimeoutMs: 20_000,
    heartbeatTimeoutMs: 15_000,
  });
}

test("each invocation gets an independent signal and cancelled checkpoint throws", async () => {
  const first = environment(Date.now());
  let prior: AbortSignal | undefined;
  await first.run(() => {
    const execution = capacityExecution();
    prior = execution.signal;
    first.cancel();
    expect(() => execution.checkpoint()).toThrow("cancelled");
    return Promise.resolve();
  });
  await environment(Date.now()).run(() => {
    const execution = capacityExecution();
    expect(execution.signal).not.toBe(prior);
    expect(execution.signal.aborted).toBe(false);
    return execution.checkpoint();
  });
});

test("cancelled capacity activity does not initialize cached worker runtime", async () => {
  const env = environment(Date.now());
  env.cancel();
  await expect(
    env.run(capacityFileActivities.sampleMediaCapacity),
  ).rejects.toThrow("cancelled");
});
