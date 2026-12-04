import type { ArtifactVersion } from "#shared/contract.ts";
import type { Transaction } from "#infrastructure/delivery-data.ts";
import { lock } from "#infrastructure/delivery-records.ts";
import { liveSet } from "#infrastructure/composition/automatic.ts";

async function environmentsMatch(
  tx: Transaction,
  original: ArtifactVersion,
  environments: {
    serviceId: string;
    acceptedVersionSetRevisionId: string | null;
    desiredVersionSetRevisionId: string | null;
    observedVersionSetRevisionId: string | null;
  }[],
) {
  for (const environment of environments.filter(
    (row) => row.serviceId === original.serviceId,
  )) {
    const revisions = [
      environment.acceptedVersionSetRevisionId,
      environment.desiredVersionSetRevisionId,
      environment.observedVersionSetRevisionId,
    ].flatMap((id) => (id === null ? [] : [id]));
    for (const revisionId of new Set(revisions)) {
      const entry = await tx.versionSetEntry.findUnique({
        where: {
          revisionId_component: { revisionId, component: original.component },
        },
        select: { artifactId: true },
      });
      if (entry?.artifactId !== original.id) return false;
    }
  }
  return true;
}

/** Lock in the same environment → qualification → version-set order as manual completion. */
export async function lockImageRefreshSelections(
  tx: Transaction,
  originals: readonly ArtifactVersion[],
) {
  const services = [
    ...new Set(originals.map((artifact) => artifact.serviceId)),
  ].toSorted();
  await lock(tx, "delivery:claim");
  for (const service of services)
    await lock(tx, `environment-catalog:${service}`);
  const environments = await tx.environment.findMany({
    where: { serviceId: { in: services } },
    select: { id: true },
  });
  for (const environment of environments.toSorted((a, b) =>
    a.id.localeCompare(b.id),
  ))
    await lock(tx, `environment:${environment.id}`);
  for (const service of services) await lock(tx, `qualification:${service}`);
  for (const service of services) await lock(tx, `versionSet:${service}`);
  return services;
}

/** Refuse to replace any changed live, environment, pending, or newer selected artifact. */
export async function imageRefreshBaselinesStillCurrent(
  tx: Transaction,
  input: {
    originals: readonly ArtifactVersion[];
    sourcePipeline: number;
    repositoryId: number;
    intentCreatedAt: Date;
    services: string[];
  },
) {
  const pending = await tx.build.findFirst({
    where: {
      serviceId: { in: input.services },
      sourceKind: "ci",
      repositoryId: input.repositoryId,
      status: "pending",
    },
    select: { id: true },
  });
  if (pending !== null) return false;
  const deployments = await tx.deployment.findFirst({
    where: {
      serviceId: { in: input.services },
      OR: [
        { status: { in: ["queued", "awaiting_approval", "running"] } },
        { recoveryRequired: true },
      ],
    },
    select: { id: true },
  });
  if (deployments !== null) return false;
  const manual = await tx.versionSet.findFirst({
    where: {
      serviceId: { in: input.services },
      automatic: false,
      createdAt: { gte: input.intentCreatedAt },
    },
    select: { id: true },
  });
  if (manual !== null) return false;
  const environments = await tx.environment.findMany({
    where: { serviceId: { in: input.services } },
    select: {
      serviceId: true,
      acceptedVersionSetRevisionId: true,
      desiredVersionSetRevisionId: true,
      observedVersionSetRevisionId: true,
      activeDeploymentId: true,
      acceptedDeployment: { select: { automatic: true } },
    },
  });
  if (
    environments.some(
      (environment) =>
        environment.activeDeploymentId !== null ||
        environment.acceptedDeployment?.automatic === false,
    )
  )
    return false;
  for (const original of input.originals) {
    const live = await liveSet(tx, original.serviceId);
    if (
      live?.entries.find((entry) => entry.component === original.component)
        ?.artifactId !== original.id
    )
      return false;
    const changed = await tx.buildArtifactSelection.findFirst({
      where: {
        component: original.component,
        artifactId: { not: original.id },
        build: {
          serviceId: original.serviceId,
          sourceKind: "ci",
          status: "verified",
          repositoryId: input.repositoryId,
          pipelineNumber: { gt: input.sourcePipeline },
        },
      },
      select: { buildId: true },
    });
    if (changed !== null) return false;
    if (!(await environmentsMatch(tx, original, environments))) return false;
  }
  return true;
}
