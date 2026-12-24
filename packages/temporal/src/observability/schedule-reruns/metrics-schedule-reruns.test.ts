import { beforeEach, expect, test } from "vitest";
import {
  clearRerunState,
  publishRerunState,
} from "./metrics-schedule-reruns.ts";
import { register } from "#observability/metrics.ts";

async function series(name: string) {
  const metric = register.getSingleMetric(`temporal_schedule_rerun_${name}`);
  const { values } = (await metric?.get()) ?? { values: [] };
  return values.map(({ labels, value }) => [
    labels["schedule_id"],
    labels["reason"],
    value,
  ]);
}

beforeEach(() => {
  clearRerunState();
});

test("each schedule shows whether its failure is pending, exhausted or refused", async () => {
  publishRerunState("prod", [
    { scheduleId: "ok", decision: { kind: "idle" } },
    {
      scheduleId: "due",
      decision: { kind: "rerun", failedRunId: "run", rerunNumber: 1 },
    },
    { scheduleId: "spent", decision: { kind: "exhausted", reruns: 2 } },
    { scheduleId: "held", decision: { kind: "refused", reason: "paused" } },
  ]);
  expect(await series("pending")).toEqual([
    ["ok", undefined, 0],
    ["due", undefined, 1],
    ["spent", undefined, 0],
    ["held", undefined, 0],
  ]);
  expect(await series("exhausted")).toContainEqual(["spent", undefined, 1]);
  expect(await series("refused")).toEqual([["held", "paused", 1]]);
});

test("the next tick replaces the last one", async () => {
  publishRerunState("prod", [
    { scheduleId: "held", decision: { kind: "refused", reason: "paused" } },
  ]);
  publishRerunState("prod", [
    { scheduleId: "held", decision: { kind: "idle" } },
  ]);
  expect(await series("refused")).toEqual([]);
});
