import { z } from "zod";
import {
  ImageComponentNameSchema,
  ServiceIdSchema,
} from "@shepherdjerred/ops-model/catalog-document-shape.ts";

/** A lock instance a step acts on (T1): `<scope>:<name>`. */
export const TargetInstanceSchema = z
  .string()
  .regex(
    /^(?:application|bucket|stack|channel|worker-pool):[a-z0-9][\w.:/@-]*$/u,
  );

/** A component of another service that the recipe binds by reference (A5). */
export const RunnerReferenceSchema = z.strictObject({
  service: ServiceIdSchema,
  component: ImageComponentNameSchema,
});
export type RunnerReference = z.infer<typeof RunnerReferenceSchema>;

export const stepFields = {
  instance: TargetInstanceSchema,
  pointOfNoReturn: z.boolean().default(false),
};

/**
 * A read-only gate that holds the restarting sync while streams play, for at
 * most `holdLimitMinutes`; an interrupted stream resumes after the restart.
 */
export const StreamIdleStepSchema = z.strictObject({
  kind: z.literal("stream-idle"),
  ...stepFields,
  holdLimitMinutes: z
    .number()
    .int()
    .min(1)
    .max(24 * 60),
});

export const KubernetesNameSchema = z
  .string()
  .regex(/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/u)
  .max(253);
export const StringMapSchema = z.record(z.string().min(1), z.string());
/** An OCI Helm repository named without a scheme, as ArgoCD accepts it (`registry.k8s.io/kueue/charts`). */
const OciRepositorySchema = z
  .string()
  .regex(/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(?::\d+)?(?:\/[a-z0-9._-]+)+$/u);
export const HttpsUrlSchema = z.url({ protocol: /^https$/u });
const InClusterHttpUrlSchema = z.url({
  protocol: /^http$/u,
  hostname:
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.svc\.cluster\.local$/u,
});
export const HelmRepoUrlSchema = z.union([
  HttpsUrlSchema,
  InClusterHttpUrlSchema,
  OciRepositorySchema,
]);
