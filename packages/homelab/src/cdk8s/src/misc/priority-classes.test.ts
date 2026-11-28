import { Testing } from "cdk8s";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { KubePriorityClass } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  BATCH_PRIORITY,
  BURST_SERVICE_PRIORITY,
  createPriorityClasses,
  INFRASTRUCTURE_NONPREEMPTING_PRIORITY,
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
        INFRASTRUCTURE_NONPREEMPTING_PRIORITY,
        INFRASTRUCTURE_PRIORITY,
        SERVICE_PRIORITY,
      ].sort(),
    );
    expect(
      classes.find((item) => item.metadata.name === BURST_SERVICE_PRIORITY)
        ?.value,
    ).toBe(100_000);
  });

  test("the non-preempting infrastructure class matches infrastructure-critical's value and never preempts", () => {
    const chart = Testing.chart();
    createPriorityClasses(chart);
    const classes = Testing.synth(chart).flatMap((document) => {
      const parsed = PriorityClassSchema.safeParse(document);
      return parsed.success ? [parsed.data] : [];
    });
    const critical = classes.find(
      (item) => item.metadata.name === INFRASTRUCTURE_PRIORITY,
    );
    const nonPreempting = classes.find(
      (item) => item.metadata.name === INFRASTRUCTURE_NONPREEMPTING_PRIORITY,
    );
    expect(nonPreempting?.value).toBe(critical?.value);
    expect(critical?.preemptionPolicy).toBe("PreemptLowerPriority");
    expect(nonPreempting?.preemptionPolicy).toBe("Never");
  });
});
