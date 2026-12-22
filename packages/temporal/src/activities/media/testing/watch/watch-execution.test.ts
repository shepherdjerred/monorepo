import { MockActivityEnvironment } from "@temporalio/testing";
import { expect, test } from "vitest";
import { ObservePlexHintInputSchema } from "@shepherdjerred/media/plex-events";
import {
  watchCall,
  watchExecution,
} from "#activities/media/watch-execution.ts";
import { plexEventNetworkActivities } from "#activities/media/plex-events.ts";
import { QUEUE_WORKER_DEFINITIONS } from "#worker-config";

function environment(at = Date.now(), overall = 180_000) {
  return new MockActivityEnvironment({
    scheduledTimestampMs: at,
    currentAttemptScheduledTimestampMs: at,
    scheduleToCloseTimeoutMs: overall,
    startToCloseTimeoutMs: 120_000,
    heartbeatTimeoutMs: 30_000,
  });
}
const input = ObservePlexHintInputSchema.parse({
  schemaVersion: 1,
  kind: "observe_plex_hint",
  operationId: "00000000-0000-4000-8000-000000000001",
  mediaId: "00000000-0000-4000-8000-000000000002",
  recoveryEpoch: 0,
  edition: "default",
  generation: 1,
  serverMachineId: "fixture-server",
  sectionId: "1",
  ratingKey: "42",
});

test("hint is registered only on the network worker", () => {
  expect(
    QUEUE_WORKER_DEFINITIONS.filter(
      (item) =>
        item.kind === "activity" && "observePlexEventHint" in item.activities,
    ).map((item) => item.role),
  ).toEqual(["media-network"]);
});
test("cancelled hints reject before lazy runtime credentials initialize", async () => {
  const cancelled = environment();
  cancelled.cancel();
  await expect(
    cancelled.run(
      (value) => plexEventNetworkActivities.observePlexEventHint(value),
      input,
    ),
  ).rejects.toThrow("Watch observation cancelled");
});
test("each invocation obtains its own signal, cancelled checkpoint throws, and exception details are discarded", async () => {
  const first = environment();
  const signal = await first.run(() => {
    const execution = watchExecution();
    first.cancel();
    expect(() => execution.checkpoint()).toThrow("Watch observation cancelled");
    return Promise.resolve(execution.signal);
  });
  await environment().run(() => {
    const next = watchExecution();
    expect(next.signal).not.toBe(signal);
    expect(next.signal.aborted).toBe(false);
    return next.checkpoint();
  });
  await expect(
    environment().run(() =>
      watchCall(() => {
        throw new Error(
          "https://private.invalid/events/plex?key=CAPABILITY_CANARY",
        );
      }),
    ),
  ).rejects.toMatchObject({
    message: "Watch observation failed",
    cause: undefined,
    details: undefined,
  });
});
