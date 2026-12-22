import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PlexExecution } from "@shepherdjerred/media/plex-events";
import { createProviderFeedWorkerActivitiesV1 } from "./provider-feed.ts";
import {
  createFeedActivityEnvironment,
  createFeedActivityTestInput,
} from "./series-pack/feed-activity.test-support.ts";

const lifecycle: string[] = [];

beforeEach(() => {
  lifecycle.splice(0);
});
afterEach(() => {
  vi.restoreAllMocks();
});
const input = createFeedActivityTestInput();
const environment = createFeedActivityEnvironment;
function runtime(check: (execution: PlexExecution) => void) {
  return {
    providerFeed: {
      matchProviderFeedSource: (
        actualInput: unknown,
        execution: PlexExecution,
      ) => {
        expect(actualInput).toBe(input);
        lifecycle.push("dispatch");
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

test("personal feed dispatches with active execution across cold loading", async () => {
  const at = Date.now();
  const check = vi.fn((execution: PlexExecution) => {
    expect(execution.signal.aborted).toBe(false);
  });
  const activity = createProviderFeedWorkerActivitiesV1(() => {
    expect(lifecycle).toEqual([]);
    lifecycle.push("load");
    return Promise.resolve(runtime(check));
  }).matchProviderFeedSource;
  expect(await environment(at).run(activity, input)).toEqual({
    status: "processed",
    processed: 1,
    nextCursor: null,
  });
  expect(lifecycle).toEqual(["load", "dispatch"]);
  expect(check).toHaveBeenCalledTimes(1);
});

test("an initially cancelled provider feed cannot initialize a runtime or dispatch provider work", async () => {
  const env = environment(Date.now());
  env.cancel();
  const load = vi.fn(() => Promise.resolve(runtime(vi.fn())));
  const activity =
    createProviderFeedWorkerActivitiesV1(load).matchProviderFeedSource;
  await expect(env.run(activity, input)).rejects.toThrow("cancelled");
  expect(load).not.toHaveBeenCalled();
  expect(lifecycle).toEqual([]);
});

test("a provider feed cancelled during lazy loading cannot dispatch provider work", async () => {
  const env = environment(Date.now());
  const check = vi.fn();
  const activity = createProviderFeedWorkerActivitiesV1(() => {
    lifecycle.push("load");
    env.cancel();
    return Promise.resolve(runtime(check));
  }).matchProviderFeedSource;
  await expect(env.run(activity, input)).rejects.toThrow("cancelled");
  expect(check).not.toHaveBeenCalled();
  expect(lifecycle).toEqual(["load"]);
});

test("a cached provider-feed runtime receives a new independent SDK capability per Activity", async () => {
  const at = Date.now();
  const executions: PlexExecution[] = [];
  const cached = runtime((execution) => {
    executions.push(execution);
  });
  const activity = createProviderFeedWorkerActivitiesV1(() =>
    Promise.resolve(cached),
  ).matchProviderFeedSource;
  await environment(at).run(activity, input);
  await environment(at + 1).run(activity, input);
  expect(executions[0]).not.toBe(executions[1]);
  expect(executions[0]?.signal).not.toBe(executions[1]?.signal);
});
