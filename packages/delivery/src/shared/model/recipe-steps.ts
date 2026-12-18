import { z } from "zod";
import {
  ArchiveComponentNameSchema,
  ImageComponentNameSchema,
} from "@shepherdjerred/ops-model/catalog-document-shape.ts";
import { StaticSitePolicySchema } from "#shared/static-site-contract.ts";
import { WorkerPoolTargetSchema } from "#shared/worker-contract.ts";
import { StreamIdleStepSchema, stepFields } from "./recipe-target.ts";

export const StaticSiteStepPolicySchema = StaticSitePolicySchema.extend({
  archiveComponent: ArchiveComponentNameSchema,
});
export const MinecraftReleaseModeSchema = z.enum([
  "verified-restore",
  "retained-volume-restart",
]);
/** Ordered sub-steps of a `kubernetes-application` recipe (T3). */
export const KubernetesStepSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("apply-safety"), ...stepFields }),
  z.strictObject({ kind: z.literal("sync"), ...stepFields }),
  z.strictObject({
    kind: z.literal("worker-rollout"),
    ...stepFields,
    target: WorkerPoolTargetSchema,
    imageComponent: ImageComponentNameSchema,
  }),
  z.strictObject({
    kind: z.literal("static-site"),
    ...stepFields,
    policy: StaticSiteStepPolicySchema,
  }),
  z.strictObject({
    kind: z.literal("archive"),
    ...stepFields,
    archiveComponent: ArchiveComponentNameSchema,
  }),
  z.strictObject({
    kind: z.literal("forum-bundle"),
    ...stepFields,
    imageComponent: ImageComponentNameSchema,
    bundleComponent: ArchiveComponentNameSchema,
  }),
  z.strictObject({
    kind: z.literal("minecraft-upgrade"),
    ...stepFields,
    imageComponent: ImageComponentNameSchema,
    releaseMode: MinecraftReleaseModeSchema,
  }),
  z.strictObject({ kind: z.literal("players-offline"), ...stepFields }),
  StreamIdleStepSchema,
]);
export type KubernetesStep = z.infer<typeof KubernetesStepSchema>;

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
