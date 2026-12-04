import { DeliveryError } from "#domain/error.ts";
import { artifactView } from "#infrastructure/delivery-data.ts";
import type { Database } from "#infrastructure/database.ts";

/** The exact original selected by this successful push, never an independently newer selection. */
export function imageRefreshSourceArtifact(
  database: Database,
  repositoryId: number,
) {
  return async (
    query: { serviceId: string; component: string; kind: "image" },
    pipelineNumber: number,
    sourceRevision: string,
  ) => {
    const selected = await database.buildArtifactSelection.findFirst({
      where: {
        component: query.component,
        build: {
          serviceId: query.serviceId,
          sourceKind: "ci",
          repositoryId,
          pipelineNumber,
          sourceRevision,
          status: "verified",
        },
        artifact: { kind: query.kind },
      },
      orderBy: { build: { registrationSequence: "desc" } },
      include: { artifact: { include: { build: true } } },
    });
    if (
      selected?.artifact.build.status !== "verified" ||
      selected.artifact.build.serviceId !== query.serviceId ||
      (["ci", "image-refresh"].includes(selected.artifact.build.sourceKind) &&
        selected.artifact.build.repositoryId !== repositoryId)
    )
      throw new DeliveryError(
        "PAUSED",
        "Verified source pipeline has no qualified image selection",
      );
    return artifactView(selected.artifact);
  };
}
