import { afterEach, expect, test, vi } from "vitest";
import type { PlexExecution } from "@shepherdjerred/media/plex-events";
import { createSeriesPackFeedWorkerActivities } from "#activities/media/series-pack-feed.ts";
import {
  createFeedActivityEnvironment,
  createFeedActivityTestInput,
} from "./feed-activity.test-support.ts";

afterEach(() => vi.restoreAllMocks());
const input = createFeedActivityTestInput();
const environment = createFeedActivityEnvironment;
function runtime(check: (execution: PlexExecution) => void) {
  return {
    seriesPackFeed: {
      matchSeriesPackFeedSource: (
        _input: unknown,
        execution: PlexExecution,
      ) => {
        check(execution);
        return Promise.resolve({
          status: "processed" as const,
          processed: 1,
          nextCursor: null,
        });
      },
    },
  };
}

test("explicit pack feed dispatches with active execution through lazy loading", async () => {
  const at = Date.now();
  const check = vi.fn((execution: PlexExecution) => {
    expect(execution.signal.aborted).toBe(false);
  });
  const activity = createSeriesPackFeedWorkerActivities(() =>
    Promise.resolve(runtime(check)),
  ).matchSeriesPackFeedSource;
  await environment(at).run(activity, input);
  expect(check).toHaveBeenCalledTimes(1);
}, 30_000);

test("a cold pack feed runtime cannot dispatch after cancellation", async () => {
  const env = environment(Date.now());
  const check = vi.fn();
  const activity = createSeriesPackFeedWorkerActivities(() => {
    env.cancel();
    return Promise.resolve(runtime(check));
  }).matchSeriesPackFeedSource;
  await expect(env.run(activity, input)).rejects.toThrow("cancelled");
  expect(check).not.toHaveBeenCalled();
}, 30_000);
