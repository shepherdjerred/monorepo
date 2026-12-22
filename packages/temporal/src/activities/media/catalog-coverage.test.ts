import { MockActivityEnvironment } from "@temporalio/testing";
import { afterEach, expect, test, vi } from "vitest";
import type { PlexExecution } from "@shepherdjerred/media/plex-events";
import type { MediaNetworkActivities } from "@shepherdjerred/media/automation";
import { createCatalogCoverageWorkerActivities } from "./catalog-coverage.ts";

afterEach(() => vi.restoreAllMocks());
const input: Parameters<MediaNetworkActivities["expandCatalogRequests"]>[0] = {
  operationId: "00000000-0000-4000-8000-000000000001",
  mediaId: "00000000-0000-4000-8000-000000000002",
  cursor: "library-series:start",
};

test("household coverage passes input and active execution across cold loading", async () => {
  const at = Date.now();
  const env = new MockActivityEnvironment({
    scheduledTimestampMs: at,
    currentAttemptScheduledTimestampMs: at,
    startToCloseTimeoutMs: 120_000,
    scheduleToCloseTimeoutMs: 180_000,
  });
  const effect = vi.fn(
    async (_input: typeof input, execution: PlexExecution) => {
      expect(_input).toEqual(input);
      expect(execution.signal.aborted).toBe(false);
      await execution.checkpoint();
      return { processed: 25, nextCursor: null };
    },
  );
  const activity = createCatalogCoverageWorkerActivities(() =>
    Promise.resolve({
      catalogCoverage: { expandCatalogRequests: effect },
    }),
  ).expandCatalogRequests;
  expect(await env.run(activity, input)).toEqual({
    processed: 25,
    nextCursor: null,
  });
  expect(effect).toHaveBeenCalledTimes(1);
});

test("cancelling a cold household coverage load cannot project episodes", async () => {
  const at = Date.now();
  const env = new MockActivityEnvironment({
    scheduledTimestampMs: at,
    currentAttemptScheduledTimestampMs: at,
    startToCloseTimeoutMs: 120_000,
    scheduleToCloseTimeoutMs: 180_000,
  });
  const effect = vi.fn(() =>
    Promise.resolve({ processed: 0, nextCursor: null }),
  );
  const activity = createCatalogCoverageWorkerActivities(() => {
    env.cancel();
    return Promise.resolve({
      catalogCoverage: { expandCatalogRequests: effect },
    });
  }).expandCatalogRequests;
  await expect(env.run(activity, input)).rejects.toThrow("cancelled");
  expect(effect).not.toHaveBeenCalled();
});
