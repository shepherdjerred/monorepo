import { describe, expect, test } from "vitest";
import { scoutQueueCanaryProbeRoutes, scoutTaskQueues } from "./identifiers.ts";
import {
  SCOUT_PERSONAL_STORE_WORKFLOW,
  ScoutPersonalStoreInputSchema,
  scoutPersonalStoreTaskQueue,
} from "./personal-store-contracts.ts";
import * as workflows from "./workflows/index.ts";

describe("the personal store's jobs", () => {
  test("have a Workflow type the bundle exports", () => {
    expect(Object.keys(workflows)).toContain(SCOUT_PERSONAL_STORE_WORKFLOW);
  });

  test("have a queue of their own", () => {
    for (const stage of ["beta", "prod"] as const) {
      const queue = scoutPersonalStoreTaskQueue(stage);
      expect(queue).toBe(`scout-${stage}-personal-store`);
      expect(Object.values(scoutTaskQueues(stage))).not.toContain(queue);
    }
  });

  test("are no part of the release check, so their queue can't stop a release", () => {
    for (const stage of ["beta", "prod"] as const) {
      const checked = scoutQueueCanaryProbeRoutes(stage, {
        includeGateway: true,
        reservedProbeSlots: true,
      }).map((route) => route.servedTaskQueue);
      expect(checked).not.toContain(scoutPersonalStoreTaskQueue(stage));
    }
  });

  test("accept only a stage and a known kind", () => {
    const input = { stage: "beta", kind: "sweep" };
    expect(ScoutPersonalStoreInputSchema.parse(input)).toEqual(input);
    expect(() =>
      ScoutPersonalStoreInputSchema.parse({ stage: "beta", kind: "erase" }),
    ).toThrow();
    expect(() =>
      ScoutPersonalStoreInputSchema.parse({ ...input, puuid: "x" }),
    ).toThrow();
  });
});
