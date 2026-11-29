import { z } from "zod";
import { ArtifactVersionSchema } from "#shared/contract.ts";

export const frozenImageRefreshShape = {
  sourcePipelineNumber: z.number().int().positive(),
  runnerImage: z
    .string()
    .regex(/^docker\.io\/shepherdjerred\/ci-base@sha256:[a-f0-9]{64}$/u),
  catalogV2: z.boolean(),
  originalArtifacts: z.array(ArtifactVersionSchema),
  targets: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]*$/u)).min(1),
};

export function refineFrozenTargets(
  value: { targets: string[] },
  context: z.RefinementCtx,
): void {
  if (
    new Set(value.targets).size !== value.targets.length ||
    value.targets.some(
      (target, index) =>
        index > 0 && target <= (value.targets[index - 1] ?? ""),
    )
  )
    context.addIssue({
      code: "custom",
      path: ["targets"],
      message: "Targets must be unique and sorted",
    });
}
