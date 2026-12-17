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
