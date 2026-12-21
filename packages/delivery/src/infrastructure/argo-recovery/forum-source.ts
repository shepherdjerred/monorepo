import { createHash } from "node:crypto";
import { z } from "zod";
import type {
  ArtifactVersion,
  DeploymentDetail,
  VersionSetRevision,
} from "#shared/contract.ts";
import { fingerprint } from "#infrastructure/delivery-records.ts";
import { renderApplication } from "#shared/model/application-render.ts";
import type { RecipeDefinition } from "#shared/model/recipe-contract.ts";
import { forumReleaseOf } from "#shared/model/recipe-view.ts";

type KubernetesRecipe = Extract<
  RecipeDefinition,
  { kind: "kubernetes-application" }
>;

const ForumParamSchema = z.object({
  helm: z.object({
    parameters: z.array(z.object({ name: z.string(), value: z.string() })),
  }),
});

const SHA256_HEX = /^[a-f0-9]{64}$/u;
const XENFORO_VERSION = /^\d+\.\d+\.\d+$/u;
const FORUM_IMAGE_REF =
  /^docker\.io\/shepherdjerred\/storm-forum@sha256:[a-f0-9]{64}$/u;

function forumReleaseId(deploymentId: string): string {
  return createHash("sha256").update(deploymentId).digest("hex").slice(0, 32);
}

function forumBundleParams(
  versionSet: VersionSetRevision,
  bundleComponent: string,
): { bundleKey: string; bundleSha256: string } | null {
  const artifact: ArtifactVersion | undefined =
    versionSet.components[bundleComponent];
  if (
    artifact?.kind !== "archive" ||
    artifact.origin.kind !== "licensed-bundle" ||
    !artifact.digest.startsWith("sha256:")
  )
    return null;
  const bundleSha256 = artifact.digest.slice("sha256:".length);
  const expectedUri = `s3://storm-forum-releases/releases/${bundleSha256}.zip`;
  if (artifact.uri !== expectedUri) return null;
  return {
    bundleKey: new URL(artifact.uri).pathname.slice(1),
    bundleSha256,
  };
}

function forumPreviousParams(
  detail: DeploymentDetail,
  policy: { imageComponent: string; bundleComponent: string },
): Record<string, string> | null {
  const previous = detail.previousAcceptedVersionSet;
  const prevVersion =
    detail.previousAcceptedConfiguration?.content["forum.xenforoVersion"];
  if (previous === null || prevVersion === undefined || prevVersion === "")
    return null;
  const prevBundle = forumBundleParams(previous, policy.bundleComponent);
  const prevImage = previous.components[policy.imageComponent];
  if (
    prevBundle === null ||
    prevImage?.kind !== "image" ||
    prevImage.uri !== "docker.io/shepherdjerred/storm-forum"
  )
    return null;
  return {
    "delivery.previousBundleSha256": prevBundle.bundleSha256,
    "delivery.previousRuntimeImage": `${prevImage.uri}@${prevImage.digest}`,
    "delivery.previousXenforoVersion": prevVersion,
  };
}

function renderSource(
  recipe: KubernetesRecipe,
  environmentId: string,
  configuration: Readonly<Record<string, string>>,
  artifacts: DeploymentDetail["versionSet"]["components"],
) {
  try {
    return renderApplication({
      recipe,
      environmentId,
      configuration,
      artifacts,
    }).spec.source;
  } catch {
    return null;
  }
}

/**
 * Renders the exact `spec.source` this deployment's `apply-safety` step wrote,
 * including the derived `forum-bundle` parameters when the recipe is a Forum release.
 */
export function renderCandidateSource(
  recipe: KubernetesRecipe,
  detail: DeploymentDetail,
): Record<string, unknown> | null {
  const forum = forumReleaseOf(recipe);
  if (forum === undefined)
    return renderSource(
      recipe,
      detail.environment.id,
      detail.configuration.content,
      detail.versionSet.components,
    );
  const selectedBundle = forumBundleParams(
    detail.versionSet,
    forum.bundleComponent,
  );
  const previous = forumPreviousParams(detail, forum);
  if (selectedBundle === null || previous === null) return null;
  const configuration: Record<string, string> = {
    ...detail.configuration.content,
    "delivery.releaseId": forumReleaseId(detail.deployment.id),
    "delivery.bundleKey": selectedBundle.bundleKey,
    "delivery.bundleSha256": selectedBundle.bundleSha256,
    ...previous,
  };
  return renderSource(
    recipe,
    detail.environment.id,
    configuration,
    detail.versionSet.components,
  );
}

function readPriorForumChainParams(
  historySource: Record<string, unknown>,
): Record<string, string> | null {
  const parsed = ForumParamSchema.safeParse(historySource);
  if (!parsed.success) return null;
  const byName = new Map(
    parsed.data.helm.parameters.map(({ name, value }) => [name, value]),
  );
  const prevSha = byName.get("delivery.previousBundleSha256");
  const prevImage = byName.get("delivery.previousRuntimeImage");
  const prevVersion = byName.get("delivery.previousXenforoVersion");
  if (
    prevSha === undefined ||
    prevImage === undefined ||
    prevVersion === undefined ||
    !SHA256_HEX.test(prevSha) ||
    !FORUM_IMAGE_REF.test(prevImage) ||
    !XENFORO_VERSION.test(prevVersion)
  )
    return null;
  return {
    "delivery.previousBundleSha256": prevSha,
    "delivery.previousRuntimeImage": prevImage,
    "delivery.previousXenforoVersion": prevVersion,
  };
}

/**
 * Verifies a synced ArgoCD history entry equals the exact previously accepted
 * selection rendered by `recipe`. For Forum releases, binds the prior accepted
 * deployment's `delivery.releaseId`, `delivery.bundleKey`, `delivery.bundleSha256`,
 * `delivery.image`, and `forum.xenforoVersion` while validating the shape of its
 * carried `delivery.previous*` migration inputs.
 */
export function matchesAcceptedHistorySource(
  recipe: KubernetesRecipe,
  detail: DeploymentDetail,
  historySource: Record<string, unknown>,
): boolean {
  if (
    detail.previousAcceptedConfiguration === null ||
    detail.previousAcceptedVersionSet === null
  )
    return false;
  const forum = forumReleaseOf(recipe);
  if (forum === undefined) {
    const accepted = renderSource(
      recipe,
      detail.environment.id,
      detail.previousAcceptedConfiguration.content,
      detail.previousAcceptedVersionSet.components,
    );
    return (
      accepted !== null && fingerprint(accepted) === fingerprint(historySource)
    );
  }
  const previousDeploymentId = detail.deployment.previousAcceptedDeploymentId;
  if (previousDeploymentId === null) return false;
  const prevBundle = forumBundleParams(
    detail.previousAcceptedVersionSet,
    forum.bundleComponent,
  );
  const chainParams = readPriorForumChainParams(historySource);
  if (prevBundle === null || chainParams === null) return false;
  const configuration: Record<string, string> = {
    ...detail.previousAcceptedConfiguration.content,
    "delivery.releaseId": forumReleaseId(previousDeploymentId),
    "delivery.bundleKey": prevBundle.bundleKey,
    "delivery.bundleSha256": prevBundle.bundleSha256,
    ...chainParams,
  };
  const accepted = renderSource(
    recipe,
    detail.environment.id,
    configuration,
    detail.previousAcceptedVersionSet.components,
  );
  return (
    accepted !== null && fingerprint(accepted) === fingerprint(historySource)
  );
}
