import { z } from "zod";
import { DeliveryError } from "#domain/error.ts";
import type { DeploymentDetail } from "#shared/contract.ts";
import { renderApplication } from "#shared/model/application-render.ts";
import { kubernetesRecipes } from "#shared/model/recipe-view.ts";
import { recipeFromPipeline } from "#shared/model/recipe-adapter.ts";
import { fingerprint } from "#infrastructure/delivery-records.ts";

const ReadbackSchema = z.object({
  spec: z.object({
    source: z.record(z.string(), z.unknown()),
    sources: z.tuple([]).optional(),
    project: z.string().optional(),
    destination: z.record(z.string(), z.unknown()).optional(),
    syncPolicy: z
      .object({
        automated: z
          .object({
            enabled: z.boolean().nullish(),
            prune: z.boolean().nullish(),
          })
          .nullish(),
      })
      .nullish(),
  }),
});

/** Automated sync may only reassert the previously accepted recipe and selection (T4). */
export function requireAcceptedSelfHealingSource(
  raw: unknown,
  detail: DeploymentDetail,
  application: string,
) {
  const parsed = ReadbackSchema.safeParse(raw);
  if (!parsed.success)
    throw new DeliveryError(
      "CONFLICT",
      `Application ${application}'s sync policy is unreadable; keep target ownership`,
    );
  const spec = parsed.data.spec;
  const automated = spec.syncPolicy?.automated;
  if (automated == null || automated.enabled === false) return;
  const definition = detail.previousAcceptedPipeline?.definition;
  const matches =
    definition === undefined
      ? []
      : kubernetesRecipes(
          definition.kind === "argocd"
            ? recipeFromPipeline(definition)
            : definition,
        ).filter((recipe) => recipe.application.name === application);
  const recipe = matches[0];
  let accepted: ReturnType<typeof renderApplication> | null = null;
  if (
    matches.length === 1 &&
    recipe !== undefined &&
    detail.previousAcceptedConfiguration !== null &&
    detail.previousAcceptedVersionSet !== null
  ) {
    try {
      accepted = renderApplication({
        recipe,
        environmentId: detail.environment.id,
        configuration: detail.previousAcceptedConfiguration.content,
        artifacts: detail.previousAcceptedVersionSet.components,
      });
    } catch {
      throw new DeliveryError(
        "CONFLICT",
        `Application ${application}'s previously accepted selection cannot be rendered; keep target ownership`,
      );
    }
  }
  if (
    accepted === null ||
    automated.prune === true ||
    spec.project !== accepted.spec.project ||
    spec.destination === undefined ||
    fingerprint(spec.destination) !== fingerprint(accepted.spec.destination) ||
    fingerprint(spec.source) !== fingerprint(accepted.spec.source)
  )
    throw new DeliveryError(
      "CONFLICT",
      `Application ${application} can self-heal a source not proven to be its previously accepted selection; keep target ownership`,
    );
}
