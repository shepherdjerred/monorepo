import { DeliveryError } from "#domain/error.ts";
import type { Principal } from "#shared/contract.ts";
import {
  ImageRefreshFrozenInputSchema,
  readImageRefreshIntent,
} from "./image-refresh-intents.ts";
import {
  artifactRow,
  ensureService,
  id,
} from "#infrastructure/delivery-data.ts";
import { audit, lock } from "#infrastructure/delivery-records.ts";
import { composeGuardedImageRefresh } from "#infrastructure/composition/verified-build.ts";
import {
  imageRefreshBaselinesStillCurrent,
  lockImageRefreshSelections,
} from "./image-refresh-cas.ts";
import type { Database } from "#infrastructure/database.ts";
import type { observeImageRefreshResult } from "./image-refresh-result-observer.ts";
import { StaleImageRefreshSource } from "./image-refresh-verifier.ts";

/** Publish only independently observed results, atomically with intent settlement. */
export async function settleImageRefresh(input: {
  database: Database;
  requestId: string;
  actor: Principal;
  repositoryId: number;
  observe: (
    intent: Awaited<ReturnType<typeof readImageRefreshIntent>>,
  ) => ReturnType<typeof observeImageRefreshResult>;
  observeTerminalFailure?: (
    intent: Awaited<ReturnType<typeof readImageRefreshIntent>>,
  ) => Promise<"failed" | "superseded" | null>;
}) {
  const intent = await readImageRefreshIntent(input.database, input.requestId);
  if (intent.requestedBy !== input.actor.id)
    throw new DeliveryError(
      "FORBIDDEN",
      "Only the image refresh owner can settle it",
    );
  if (["succeeded", "failed", "canceled", "superseded"].includes(intent.state))
    return intent;
  if (intent.state !== "bound" || intent.jobUid === null)
    throw new DeliveryError("CONFLICT", "Image refresh is not bound to a Job");
  const terminalFailure = await input.observeTerminalFailure?.(intent);
  if (terminalFailure !== undefined && terminalFailure !== null) {
    return input.database.$transaction(async (tx) => {
      await lock(tx, "image-refresh-intents");
      const current = await tx.imageRefreshIntent.findUniqueOrThrow({
        where: { id: intent.id },
      });
      if (current.state === terminalFailure) return current;
      if (
        current.state !== "bound" ||
        current.jobUid !== intent.jobUid ||
        current.requestedBy !== input.actor.id
      )
        throw new DeliveryError(
          "CONFLICT",
          "Image refresh changed during settlement",
        );
      return tx.imageRefreshIntent.update({
        where: { id: intent.id },
        data: { state: terminalFailure },
      });
    });
  }
  if (intent.attestedPodUid === null)
    throw new DeliveryError("PAUSED", "Image refresh has no attested Pod");
  const frozen = ImageRefreshFrozenInputSchema.parse({
    sourcePipelineNumber: intent.sourcePipelineNumber,
    runnerImage: intent.runnerImage,
    catalogV2: intent.catalogV2,
    originalArtifacts: intent.originalArtifacts,
    targets: intent.targets,
  });
  let observed: Awaited<ReturnType<typeof observeImageRefreshResult>>;
  try {
    // This observer must authenticate terminal Job and Pod evidence before it
    // checks source freshness and can report a stale-source result.
    observed = await input.observe(intent);
  } catch (error) {
    if (!(error instanceof StaleImageRefreshSource)) throw error;
    return input.database.$transaction(async (tx) => {
      await lock(tx, "image-refresh-intents");
      const current = await tx.imageRefreshIntent.findUniqueOrThrow({
        where: { id: intent.id },
      });
      if (current.state === "superseded") return current;
      if (
        current.state !== "bound" ||
        current.jobUid !== intent.jobUid ||
        current.attestedPodUid !== intent.attestedPodUid ||
        current.requestedBy !== input.actor.id
      )
        throw new DeliveryError(
          "CONFLICT",
          "Image refresh changed during settlement",
        );
      return tx.imageRefreshIntent.update({
        where: { id: intent.id },
        data: { state: "superseded" },
      });
    });
  }
  return input.database.$transaction(async (tx) => {
    await lock(tx, "image-refresh-intents");
    const current = await tx.imageRefreshIntent.findUniqueOrThrow({
      where: { id: intent.id },
    });
    if (current.state === "succeeded") return current;
    if (
      current.state !== "bound" ||
      current.jobUid !== intent.jobUid ||
      current.attestedPodUid !== intent.attestedPodUid ||
      current.requestedBy !== input.actor.id
    )
      throw new DeliveryError(
        "CONFLICT",
        "Image refresh changed during settlement",
      );
    const originals = new Map(
      frozen.originalArtifacts.map((artifact) => [
        artifact.component,
        artifact,
      ]),
    );
    const services = new Map<string, string[]>();
    for (const target of frozen.targets) {
      const original = originals.get(`image:${target}`);
      if (original?.serviceId !== intent.serviceId)
        throw new DeliveryError(
          "INVALID",
          "Image refresh original inventory is incomplete",
        );
      const stored = await tx.artifact.findUnique({
        where: { id: original.id },
        include: { build: true },
      });
      if (
        stored?.build.status !== "verified" ||
        stored.build.serviceId !== original.serviceId ||
        stored.component !== original.component ||
        stored.digest !== original.digest ||
        stored.uri !== original.uri
      )
        throw new DeliveryError(
          "INVALID",
          "Image refresh original is no longer qualified",
        );
      const targets = services.get(original.serviceId) ?? [];
      targets.push(target);
      services.set(original.serviceId, targets);
    }
    const lockedServices = await lockImageRefreshSelections(
      tx,
      frozen.originalArtifacts,
    );
    const unchanged = await imageRefreshBaselinesStillCurrent(tx, {
      originals: frozen.originalArtifacts,
      sourcePipeline: frozen.sourcePipelineNumber,
      repositoryId: input.repositoryId,
      intentCreatedAt: intent.createdAt,
      services: lockedServices,
    });
    if (!unchanged)
      return tx.imageRefreshIntent.update({
        where: { id: intent.id },
        data: { state: "superseded" },
      });
    for (const [serviceId, targets] of [...services].toSorted(([a], [b]) =>
      a.localeCompare(b),
    )) {
      await ensureService(tx, serviceId);
      const buildId = id();
      const produced = targets.flatMap((target) => {
        const digest = observed.receipt.digests[`shepherdjerred/${target}`];
        if (digest === undefined) return [];
        const original = originals.get(`image:${target}`);
        if (original === undefined)
          throw new DeliveryError(
            "INVALID",
            "Image refresh original is absent",
          );
        const runtimeDigests =
          observed.runtimeDigests[`shepherdjerred/${target}`];
        if (runtimeDigests === undefined)
          throw new DeliveryError(
            "INVALID",
            "Image refresh runtime manifest is absent",
          );
        return [
          artifactRow({
            id: id(),
            component: `image:${target}`,
            kind: "image",
            uri: original.uri,
            digest,
            runtimeDigests,
            requires: {},
            version: `2.0.0-${String(1_000_000 + frozen.sourcePipelineNumber)}`,
            origin: { kind: "first-party" },
          }),
        ];
      });
      const build = await tx.build.create({
        data: {
          id: buildId,
          requestId: `${intent.id}/${serviceId}`,
          serviceId,
          sourceRevision: intent.sourceRevision,
          sourceKind: "image-refresh",
          ciUrl: null,
          verifiedAt: new Date(),
          status: "verified",
          repositoryId: input.repositoryId,
          pipelineNumber: frozen.sourcePipelineNumber,
          imageRefreshIntentId: intent.id,
          artifacts: { create: produced },
        },
      });
      const selections = targets.map((target) => {
        const component = `image:${target}`;
        const producedArtifact = produced.find(
          (entry) => entry.component === component,
        );
        const original = originals.get(component);
        if (original === undefined)
          throw new DeliveryError(
            "INVALID",
            "Image refresh selection is absent",
          );
        return {
          buildId,
          component,
          artifactId: producedArtifact?.id ?? original.id,
        };
      });
      await tx.buildArtifactSelection.createMany({ data: selections });
      await audit(tx, input.actor, {
        action: "build.verified",
        entityId: buildId,
        requestId: intent.id,
        metadata: {
          sourceKind: "image-refresh",
          sourceRevision: intent.sourceRevision,
        },
      });
      await composeGuardedImageRefresh(tx, build);
    }
    return tx.imageRefreshIntent.update({
      where: { id: intent.id },
      data: { state: "succeeded", scanReport: observed.receipt.osScans },
    });
  });
}
