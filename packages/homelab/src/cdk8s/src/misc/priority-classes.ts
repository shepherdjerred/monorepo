import type { Chart } from "cdk8s";
import { KubePriorityClass } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";

export const INFRASTRUCTURE_PRIORITY = "infrastructure-critical";
/**
 * Infrastructure that must schedule ahead of everything else but never take
 * a node's memory from running pods: it waits Pending for room instead. The
 * liskov RAM workspace pool uses it, so it never preempts a CI pod.
 */
export const INFRASTRUCTURE_NONPREEMPTING_PRIORITY =
  "infrastructure-nonpreempting";
export const SERVICE_PRIORITY = "service-standard";
export const BURST_SERVICE_PRIORITY = "service-burst";
export const BATCH_PRIORITY = "batch-low";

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
  new KubePriorityClass(chart, "infrastructure-nonpreempting", {
    metadata: { name: INFRASTRUCTURE_NONPREEMPTING_PRIORITY },
    value: 1_000_000,
    globalDefault: false,
    preemptionPolicy: "Never",
    description:
      "Infrastructure that waits for room instead of preempting: the liskov RAM workspace pool",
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
      "Retryable background workloads: CI builds and Glitter workers",
  });
}
