import { ArtifactVersionSchema } from "#shared/contract.ts";
import { DeliveryError } from "#domain/error.ts";
import { ciIdentity } from "#infrastructure/qualification.ts";
import type { ImageRefreshIntentInput } from "./image-refresh-intents.ts";
import type { PublicationOwners } from "@shepherdjerred/ops-model/delivery-catalog/publication-owners.ts";
import { firstPartyImageRepository } from "@shepherdjerred/version-catalog/image-registry";

export function imageRefreshServiceOwners(policy: {
  targets: string[];
  owners: PublicationOwners;
}) {
  const services = [
    ...new Set(
      policy.targets
        .filter((target) => policy.owners.imageActive(target))
        .map((target) => policy.owners.image(target)),
    ),
  ].toSorted();
  if (services.length === 0)
    throw new DeliveryError(
      "PAUSED",
      "Image refresh has no active service owners",
    );
  return services;
}

/** Snapshot reviewed policy and already-qualified originals; no caller-provided artifact enters the Job. */
export function createImageRefreshFreeze(input: {
  sourceArtifact: (
    query: { serviceId: string; component: string; kind: "image" },
    pipelineNumber: number,
    sourceRevision: string,
  ) => Promise<unknown>;
  repositoryId: number;
  ciOrigin: string;
  approvedRunnerImage: string;
  /** Must compare deployed compiled policy and immutable source policy, failing closed on drift. */
  verifiedSourcePolicy: (
    sourceRevision: string,
  ) => Promise<{ targets: string[]; owners: PublicationOwners }>;
  verifySource: (request: ImageRefreshIntentInput) => Promise<void>;
}) {
  return async (request: ImageRefreshIntentInput) => {
    const source = ciIdentity(
      request.sourceCiUrl,
      input.ciOrigin,
      input.repositoryId,
    );
    const policy = await input.verifiedSourcePolicy(request.sourceRevision);
    const targets = policy.targets
      .filter(
        (name) =>
          policy.owners.imageActive(name) &&
          policy.owners.image(name) === request.serviceId,
      )
      .toSorted();
    if (targets.length === 0 || new Set(targets).size !== targets.length)
      throw new DeliveryError(
        "INVALID",
        "Image refresh target policy is empty or contains duplicates",
      );
    const originalArtifacts = await Promise.all(
      targets.map(async (name) => {
        const serviceId = policy.owners.image(name);
        const component = `image:${name}`;
        const artifact = ArtifactVersionSchema.parse(
          await input.sourceArtifact(
            { serviceId, component, kind: "image" },
            source.pipelineNumber,
            request.sourceRevision,
          ),
        );
        if (
          artifact.serviceId !== serviceId ||
          artifact.component !== component ||
          artifact.kind !== "image" ||
          artifact.uri !== firstPartyImageRepository(name) ||
          artifact.origin.kind !== "first-party"
        )
          throw new DeliveryError(
            "INVALID",
            `Qualified image ${name} differs from reviewed ownership`,
          );
        return artifact;
      }),
    );
    await input.verifySource(request);
    return {
      sourcePipelineNumber: source.pipelineNumber,
      runnerImage: input.approvedRunnerImage,
      catalogV2: policy.owners.registry === "v2",
      originalArtifacts,
      targets,
    };
  };
}
