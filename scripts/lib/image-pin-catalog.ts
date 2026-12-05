import {
  publicationOwners,
  type PublicationOwners,
} from "@shepherdjerred/ops-model/delivery-catalog/publication-owners.ts";
import { ArtifactVersionSchema } from "@shepherdjerred/delivery/artifact-contract";
import type { ArtifactVersion } from "@shepherdjerred/delivery/contract";
import {
  APPLICATION_IMAGE_TARGETS,
  INFRASTRUCTURE_IMAGE_TARGETS,
} from "../../ci/scripts/images/image-targets.ts";
import { firstPartyImageRepository } from "@shepherdjerred/version-catalog/image-registry";

export const CANONICAL_IMAGE_TARGETS = [
  ...APPLICATION_IMAGE_TARGETS,
  ...INFRASTRUCTURE_IMAGE_TARGETS,
];
export type QualifiedImageInventory = ReadonlyMap<string, ArtifactVersion>;

/** An image's Delivery identity, owned by its Delivery catalog declaration. */
export function imageIdentity(
  name: string,
  owners: PublicationOwners = publicationOwners(),
) {
  if (!CANONICAL_IMAGE_TARGETS.includes(name))
    throw new Error(`Unknown CI image recipe ${name}`);
  return {
    serviceId: owners.image(name),
    component: `image:${name}`,
    kind: "image" as const,
    uri: firstPartyImageRepository(name),
  };
}

/** A reuse record is the original qualified artifact, never a new producer output. */
export function qualifiedImage(
  name: string,
  raw: unknown,
  owners: PublicationOwners = publicationOwners(),
): ArtifactVersion {
  const identity = imageIdentity(name, owners);
  const artifact = ArtifactVersionSchema.parse(raw);
  if (
    artifact.serviceId !== identity.serviceId ||
    artifact.component !== identity.component ||
    artifact.uri !== identity.uri ||
    artifact.kind !== identity.kind ||
    artifact.origin.kind !== "first-party"
  ) {
    throw new Error(
      `Qualified image ${name} differs from its canonical owner/component/repository`,
    );
  }
  return artifact;
}

export function unbuiltImageOriginals(
  inventory: QualifiedImageInventory,
  built: readonly string[],
) {
  const produced = new Set(built);
  return [...inventory]
    .filter(([name]) => !produced.has(name))
    .map(([, artifact]) => artifact);
}
