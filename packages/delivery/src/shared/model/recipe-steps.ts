import type { KubernetesStep } from "./recipe-contract.ts";

/** The instance a step of this kind must name: the application, a worker pool or a bucket. */
export function stepInstanceExpectation(
  step: KubernetesStep,
  application: string,
): string {
  switch (step.kind) {
    case "worker-rollout":
      return `worker-pool:${step.target}`;
    case "static-site":
      return `bucket:${step.policy.bucket}`;
    case "apply-safety":
    case "sync":
    case "archive":
    case "forum-bundle":
    case "minecraft-upgrade":
    case "players-offline":
    case "stream-idle":
      return application;
  }
}

export function stepComponents(step: KubernetesStep): string[] {
  switch (step.kind) {
    case "worker-rollout":
    case "minecraft-upgrade":
      return [step.imageComponent];
    case "static-site":
      return [step.policy.archiveComponent];
    case "archive":
      return [step.archiveComponent];
    case "forum-bundle":
      return [step.imageComponent, step.bundleComponent];
    case "apply-safety":
    case "sync":
    case "players-offline":
    case "stream-idle":
      return [];
  }
}
