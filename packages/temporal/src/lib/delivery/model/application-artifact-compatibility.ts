import type { DeploymentDetail } from "@shepherdjerred/delivery/contract";
import { readDeliveryImageLabels } from "./oci-image-labels.ts";
import type { KubernetesApplicationRecipe } from "./recipe.ts";
import {
  ApplicationArtifactCompatibilityError,
  assertTrackedWorkerCompatibility,
} from "./tracked-worker-compatibility.ts";

const MEDIA_SCHEMA_GENERATIONS_LABEL =
  "red.sjer.delivery.media-schema-generations";
const MEDIA_IMAGE_COMPONENTS = [
  "image:media",
  "image:temporal-worker",
] as const;

/**
 * A new Media selection can use the current configuration with historical
 * artifacts, through an explicit deploy or a tracked worker recomposition.
 * Check both frozen images before writing the Application.
 */
async function assertMediaSchemaCompatibility(
  current: DeploymentDetail,
): Promise<void> {
  if (current.deployment.environmentId !== "media/prod") return;
  const generation = current.configuration.content["mediaSchemaGeneration"];
  if (generation === undefined || generation === "1") return;

  for (const component of MEDIA_IMAGE_COMPONENTS) {
    const artifact = current.versionSet.components[component];
    if (artifact?.origin.kind === "first-party") {
      const labels = await readDeliveryImageLabels(artifact).catch(
        (error: unknown) => {
          throw new ApplicationArtifactCompatibilityError(
            `Could not verify the Media schema capability for ${component} (${artifact.id}).`,
            { cause: error },
          );
        },
      );
      const generations = (labels[MEDIA_SCHEMA_GENERATIONS_LABEL] ?? "").split(
        ",",
      );
      if (generations.includes(generation)) continue;
    }

    throw new ApplicationArtifactCompatibilityError(
      `Media schema generation ${generation} requires ${component} with ${MEDIA_SCHEMA_GENERATIONS_LABEL} including ${generation}. Selected ${artifact?.id ?? "no artifact"}.`,
    );
  }
}

export async function assertApplicationArtifactCompatibility(
  current: DeploymentDetail,
  recipe: KubernetesApplicationRecipe,
  archiveBytes: Uint8Array | null,
): Promise<void> {
  await assertMediaSchemaCompatibility(current);
  await assertTrackedWorkerCompatibility(current, recipe, archiveBytes);
}
