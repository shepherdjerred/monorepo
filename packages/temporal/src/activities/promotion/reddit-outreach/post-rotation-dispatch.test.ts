import { MockActivityEnvironment } from "@temporalio/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { promotionConfig } from "#config/promotion.ts";
import { promotionStore } from "#activities/promotion/store.ts";
import type * as StoreModule from "#activities/promotion/store.ts";
import { memoryPromotionStore } from "#activities/promotion/test-support.ts";
import { inspectPromotionTick } from "#activities/promotion/control/dispatch.ts";
import {
  stormPromotionSolverAllowanceUsd,
  stormPromotionSolverLastSuccessTimestampSeconds,
  stormPromotionSolverReservedUsd,
} from "#observability/metrics-promotion.ts";

vi.mock("#config/promotion.ts", () => ({ promotionConfig: vi.fn() }));
vi.mock("#activities/promotion/store.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof StoreModule>()),
  promotionStore: vi.fn(),
}));

const reddit = [
  "reddit-minecraftserver",
  "reddit-minecraftservers",
  "reddit-smp",
  "reddit-mcservers",
];

beforeEach(() => {
  // 16:00 Pacific on December 25.
  vi.useFakeTimers({ now: Date.parse("2026-12-26T00:00:00Z") });
  const store = memoryPromotionStore();
  vi.mocked(promotionStore).mockReturnValue(store);
  vi.mocked(promotionConfig).mockResolvedValue({
    enabled: true,
    available: true,
    enabledTargets: ["pmc", ...reddit],
    model: "gpt-6-luna",
    maxSteps: 80,
    timeoutMinutes: 15,
    monthlySolverUsd: 10,
    dailySpendUsd: 5,
  });
});
afterEach(() => {
  vi.useRealTimers();
});

async function tick(scheduled: boolean) {
  return await new MockActivityEnvironment({
    workflowExecution: { workflowId: "storm-promotion-dispatch", runId: "run" },
  }).run(inspectPromotionTick, scheduled);
}

it("schedules one Reddit post and a backup an hour later, beside other sites", async () => {
  const result = await tick(true);
  const posts = result.dueTargetIds.filter((id) => id.startsWith("reddit-"));
  expect(result.dueTargetIds).toContain("pmc");
  expect(posts).toHaveLength(2);
  expect(new Set(posts.map((id) => result.notBefore[id]))).toEqual(
    new Set(["2026-12-26T00:00:00.000Z", "2026-12-26T01:00:00.000Z"]),
  );
});

it("lists every due community when a person inspects the queue", async () => {
  const result = await tick(false);
  expect(result.dueTargetIds.filter((id) => reddit.includes(id))).toHaveLength(
    reddit.length,
  );
});

it("publishes the allowance and current UTC month's ledger without making a solve", async () => {
  const store = promotionStore();
  await store.put(
    "solver/2026-12.json",
    {
      version: 1,
      charges: {
        settled: {
          occurrenceId: "settled",
          taskId: 1,
          reservedMicrousd: 10_000,
          chargedMicrousd: 2500,
        },
        pending: {
          occurrenceId: "pending",
          taskId: null,
          reservedMicrousd: 10_000,
          chargedMicrousd: null,
        },
      },
    },
    undefined,
  );
  await tick(true);
  const reserved = await stormPromotionSolverReservedUsd.get();
  const allowance = await stormPromotionSolverAllowanceUsd.get();
  const observedAt =
    await stormPromotionSolverLastSuccessTimestampSeconds.get();
  expect(reserved.values).toContainEqual(
    expect.objectContaining({ value: 0.0125 }),
  );
  expect(allowance.values).toContainEqual(
    expect.objectContaining({ value: 10 }),
  );
  expect(observedAt.values).toContainEqual(
    expect.objectContaining({ value: Date.now() / 1000 }),
  );
});
