import { z } from "zod";
import raw from "@shepherdjerred/ops-model/image-targets.json" with { type: "json" };

const Name = z.string().regex(/^[a-z0-9][a-z0-9-]*$/u);
export const ImageTargetsPolicySchema = z
  .object({
    schemaVersion: z.literal(1),
    applications: z.record(Name, z.string().min(1)),
    infrastructure: z.array(Name),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      new Set(value.infrastructure).size !== value.infrastructure.length ||
      value.infrastructure.some((name) => name in value.applications)
    )
      context.addIssue({
        code: "custom",
        message: "Image target identities must be unique",
      });
  });
export const IMAGE_TARGET_POLICY = ImageTargetsPolicySchema.parse(raw);
export const IMAGE_TARGET_OWNERS: Readonly<Record<string, string>> =
  IMAGE_TARGET_POLICY.applications;
export const IMAGE_TARGET_REGISTRY: Readonly<
  Record<string, { readonly owner: string }>
> = Object.fromEntries(
  Object.entries(IMAGE_TARGET_OWNERS).map(([name, owner]) => [name, { owner }]),
);
export const APPLICATION_IMAGE_TARGETS =
  Object.keys(IMAGE_TARGET_OWNERS).sort();
export const INFRASTRUCTURE_IMAGE_TARGETS: readonly string[] =
  IMAGE_TARGET_POLICY.infrastructure;
export const ALL_IMAGE_TARGETS = [...APPLICATION_IMAGE_TARGETS, "infra"].sort();
