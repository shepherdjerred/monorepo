import type { Chart } from "cdk8s";
import { KubePriorityClass } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";

export const INFRASTRUCTURE_PRIORITY = "infrastructure-critical";
export const SERVICE_PRIORITY = "service-standard";
export const BURST_SERVICE_PRIORITY = "service-burst";
export const BATCH_PRIORITY = "batch-low";
/**
 * Woodpecker CI step, service and clone pods: the lowest priority in the
 * cluster, below `batch-low`. Nothing but the RAM workspace pool may preempt
 * them, and they never preempt anything.
 */
export const CI_STEP_PRIORITY = "ci-step";
export const CI_STEP_PRIORITY_VALUE = 500;
/**
 * liskov's RAM workspace pool pod. It must get its memory after a reboot even
 * when CI pods filled the node first, so it may preempt, but only pods below
 * it: CI steps (`ci-step`). Delivery's stage Jobs and mc-sandbox pods run at
 * `batch-low`, above it, so it never preempts them, nor any service.
 */
export const CI_RAM_POOL_PRIORITY = "ci-ram-pool-reclaim";
export const CI_RAM_POOL_PRIORITY_VALUE = 750;

export function createPriorityClasses(chart: Chart) {
  new KubePriorityClass(chart, "service-burst", {
    metadata: { name: BURST_SERVICE_PRIORITY },
    value: 100_000,
    globalDefault: false,
    preemptionPolicy: "PreemptLowerPriority",
    description:
      "Interactive services may reclaim batch reservations, but never preempt equal-priority normal services",
  });
  new KubePriorityClass(chart, "infrastructure-critical", {
    metadata: { name: INFRASTRUCTURE_PRIORITY },
    value: 1_000_000,
    globalDefault: false,
    preemptionPolicy: "PreemptLowerPriority",
    description:
      "Critical infrastructure: monitoring, logging, storage CSI, ArgoCD",
  });

  new KubePriorityClass(chart, "service-standard", {
    metadata: { name: SERVICE_PRIORITY },
    value: 100_000,
    globalDefault: true,
    preemptionPolicy: "Never",
    description: "Standard services: homeassistant, plex, mail, etc.",
  });

  new KubePriorityClass(chart, "batch-low", {
    metadata: { name: BATCH_PRIORITY },
    value: 1000,
    globalDefault: false,
    preemptionPolicy: "Never",
    description:
      "Retryable background workloads: Delivery stage Jobs, mc-sandbox pods and Glitter workers",
  });

  new KubePriorityClass(chart, CI_RAM_POOL_PRIORITY, {
    metadata: { name: CI_RAM_POOL_PRIORITY },
    value: CI_RAM_POOL_PRIORITY_VALUE,
    globalDefault: false,
    preemptionPolicy: "PreemptLowerPriority",
    description:
      "liskov's RAM workspace pool: may preempt CI step pods, and nothing else, to get its memory",
  });

  new KubePriorityClass(chart, CI_STEP_PRIORITY, {
    metadata: { name: CI_STEP_PRIORITY },
    value: CI_STEP_PRIORITY_VALUE,
    globalDefault: false,
    preemptionPolicy: "Never",
    description:
      "Woodpecker CI pods: the lowest priority, reclaimable only by the RAM workspace pool",
  });
}
