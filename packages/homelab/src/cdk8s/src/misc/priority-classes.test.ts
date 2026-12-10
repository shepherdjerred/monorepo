import { Testing } from "cdk8s";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { KubePriorityClass } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  BATCH_PRIORITY,
  BURST_SERVICE_PRIORITY,
  CI_RAM_POOL_PRIORITY,
  CI_STEP_PRIORITY,
  createPriorityClasses,
  INFRASTRUCTURE_PRIORITY,
  SERVICE_PRIORITY,
} from "./priority-classes.ts";

const PriorityClassSchema = z.object({
  apiVersion: z.literal("scheduling.k8s.io/v1"),
  kind: z.literal("PriorityClass"),
  metadata: z.object({ name: z.string() }),
  value: z.number(),
  preemptionPolicy: z.string(),
});

describe("priority classes", () => {
  test("createPriorityClasses uses the generated KubePriorityClass import", () => {
    expect(KubePriorityClass.GVK).toEqual({
      apiVersion: "scheduling.k8s.io/v1",
      kind: "PriorityClass",
    });

    const chart = Testing.chart();
    createPriorityClasses(chart);
    const classes = Testing.synth(chart).flatMap((document) => {
      const parsed = PriorityClassSchema.safeParse(document);
      return parsed.success ? [parsed.data] : [];
    });

    expect(classes.map((item) => item.metadata.name).sort()).toEqual(
      [
        BATCH_PRIORITY,
        BURST_SERVICE_PRIORITY,
        CI_RAM_POOL_PRIORITY,
        CI_STEP_PRIORITY,
        INFRASTRUCTURE_PRIORITY,
        SERVICE_PRIORITY,
      ].sort(),
    );
    expect(
      classes.find((item) => item.metadata.name === BURST_SERVICE_PRIORITY)
        ?.value,
    ).toBe(100_000);
  });

  test("the RAM workspace pool may preempt CI step pods and nothing else", () => {
    const chart = Testing.chart();
    createPriorityClasses(chart);
    const classes = Testing.synth(chart).flatMap((document) => {
      const parsed = PriorityClassSchema.safeParse(document);
      return parsed.success ? [parsed.data] : [];
    });
    const value = (name: string) => {
      const found = classes.find((item) => item.metadata.name === name);
      if (found === undefined) throw new Error(`Missing class ${name}`);
      return found;
    };
    const pool = value(CI_RAM_POOL_PRIORITY);
    expect(pool.preemptionPolicy).toBe("PreemptLowerPriority");
    // Preemption only reaches lower values: exactly the CI step class.
    expect(
      classes
        .filter((item) => item.value < pool.value)
        .map((item) => item.metadata.name),
    ).toEqual([CI_STEP_PRIORITY]);
    // Delivery stage Jobs and mc-sandbox pods (batch-low) and every service
    // sit above it, so it can never preempt them.
    expect(value(BATCH_PRIORITY).value).toBeGreaterThan(pool.value);
    expect(value(CI_STEP_PRIORITY).preemptionPolicy).toBe("Never");
    // Pods without a class get the global default, far above both.
    expect(value(SERVICE_PRIORITY).value).toBeGreaterThan(pool.value);
  });
});
