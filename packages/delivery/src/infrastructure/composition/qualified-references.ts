import { z } from "zod";
import { DeliveryError } from "#domain/error.ts";
import type { Database } from "#infrastructure/database.ts";
import type { Transaction } from "#infrastructure/delivery-data.ts";
import { lock } from "#infrastructure/delivery-records.ts";
import {
  composeAutomatic,
  declaredComponents,
  liveSet,
  requiredComponents,
} from "./automatic.ts";

/** Record work in the same transaction that qualifies its source. */
export async function enqueueQualifiedReferences(
  tx: Transaction,
  build: { id: string; serviceId: string },
) {
  const references = await tx.componentReference.findMany({
    where: { sourceServiceId: build.serviceId, mode: "pinned" },
    include: { service: true },
  });
  const targets = [
    ...new Set(
      references
        .filter(
          (reference) =>
            declaredComponents(reference.service.components).includes(
              reference.component,
            ) &&
            !requiredComponents(reference.service.components).includes(
              reference.component,
            ),
        )
        .map((reference) => reference.serviceId),
    ),
  ];
  await tx.qualifiedReferenceRecompose.createMany({
    data: targets.map((targetServiceId) => ({
      sourceBuildId: build.id,
      targetServiceId,
    })),
    skipDuplicates: true,
  });
}

/** Recover a qualified producer that existed before its optional reference was declared. */
async function discoverExistingReferences(database: Database) {
  const references = await database.componentReference.findMany({
    where: { mode: "pinned" },
    include: { service: true },
    orderBy: [{ sourceServiceId: "asc" }, { serviceId: "asc" }],
    take: 1001,
  });
  if (references.length > 1000)
    throw new DeliveryError(
      "PAUSED",
      "Too many reference declarations to reconcile safely",
    );
  for (const reference of references) {
    if (
      requiredComponents(reference.service.components).includes(
        reference.component,
      ) ||
      !declaredComponents(reference.service.components).includes(
        reference.component,
      )
    )
      continue;
    const live = await liveSet(database, reference.sourceServiceId);
    if (live?.qualifiedBuildId === null || live?.qualifiedBuildId === undefined)
      continue;
    const build = await database.build.findUnique({
      where: { id: live.qualifiedBuildId },
    });
    if (
      build?.status !== "verified" ||
      build.serviceId !== reference.sourceServiceId
    )
      continue;
    await database.qualifiedReferenceRecompose.createMany({
      data: [{ sourceBuildId: build.id, targetServiceId: reference.serviceId }],
      skipDuplicates: true,
    });
  }
}

function isNotReady(input: {
  pending: unknown;
  activeDeployment: unknown;
  manualAccepted: unknown;
  source: Awaited<ReturnType<typeof liveSet>>;
  targetLive: Awaited<ReturnType<typeof liveSet>>;
  components: unknown;
}) {
  return (
    input.pending !== null ||
    input.activeDeployment !== null ||
    input.manualAccepted !== null ||
    input.source?.qualifiedBuildId == null ||
    input.targetLive?.orderMajor == null ||
    requiredComponents(input.components).some(
      (component) =>
        input.targetLive?.entries.some(
          (item) => item.component === component,
        ) !== true,
    )
  );
}

async function qualifiedOutputs(
  tx: Transaction,
  references: { component: string; sourceComponent: string }[],
  source: NonNullable<Awaited<ReturnType<typeof liveSet>>>,
  identity: { serviceId: string; repositoryId: number },
) {
  const outputs: Record<string, string> = {};
  for (const reference of references) {
    const selected = source.entries.find(
      (item) => item.component === reference.sourceComponent,
    );
    if (selected === undefined) return null;
    const artifact = await tx.artifact.findUniqueOrThrow({
      where: { id: selected.artifactId },
      include: { build: true },
    });
    if (
      artifact.component !== reference.sourceComponent ||
      artifact.build.status !== "verified" ||
      artifact.build.serviceId !== identity.serviceId ||
      artifact.build.repositoryId !== identity.repositoryId ||
      artifact.build.sourceKind !== "ci"
    )
      throw new DeliveryError(
        "INVALID",
        "Pinned reference artifact lacks canonical CI qualification",
      );
    outputs[reference.component] = artifact.id;
  }
  return outputs;
}

function canonicalProducer(
  producer: {
    status: string;
    serviceId: string;
    repositoryId: number | null;
    sourceKind: string;
  } | null,
  serviceId: string,
  repositoryId: number,
) {
  return (
    producer?.status === "verified" &&
    producer.serviceId === serviceId &&
    producer.repositoryId === repositoryId &&
    producer.sourceKind === "ci"
  );
}

async function reconcileOne(
  database: Database,
  request: { sourceBuildId: string; targetServiceId: string },
  repositoryId: number,
) {
  return database.$transaction(async (tx) => {
    await lock(
      tx,
      `qualified-reference:${request.sourceBuildId}:${request.targetServiceId}`,
    );
    const entry = await tx.qualifiedReferenceRecompose.findUniqueOrThrow({
      where: { sourceBuildId_targetServiceId: request },
    });
    if (entry.state === "done") return "done" as const;
    const sourceBuild = await tx.build.findUniqueOrThrow({
      where: { id: entry.sourceBuildId },
    });
    const services = [
      ...new Set([sourceBuild.serviceId, entry.targetServiceId]),
    ].toSorted();
    await lock(tx, "delivery:claim");
    for (const service of services)
      await lock(tx, `environment-catalog:${service}`);
    const environmentRows = await tx.environment.findMany({
      where: { serviceId: { in: services } },
      select: { id: true },
    });
    for (const environment of environmentRows.toSorted((left, right) =>
      left.id.localeCompare(right.id),
    ))
      await lock(tx, `environment:${environment.id}`);
    for (const service of services) await lock(tx, `qualification:${service}`);
    for (const service of services) await lock(tx, `versionSet:${service}`);
    const target = await tx.service.findUnique({
      where: { id: entry.targetServiceId },
    });
    if (target?.lifecycle !== "active") {
      await tx.qualifiedReferenceRecompose.update({
        where: { sourceBuildId_targetServiceId: request },
        data: { state: "done", attempts: { increment: 1 } },
      });
      return "done" as const;
    }
    const refs = await tx.componentReference.findMany({
      where: {
        sourceServiceId: sourceBuild.serviceId,
        serviceId: entry.targetServiceId,
        mode: "pinned",
      },
    });
    const optional = refs.filter(
      (reference) =>
        declaredComponents(target.components).includes(reference.component) &&
        !requiredComponents(target.components).includes(reference.component),
    );
    if (optional.length === 0) {
      await tx.qualifiedReferenceRecompose.update({
        where: { sourceBuildId_targetServiceId: request },
        data: { state: "done", attempts: { increment: 1 } },
      });
      return "done" as const;
    }
    const pending = await tx.build.findFirst({
      where: { serviceId: target.id, sourceKind: "ci", status: "pending" },
      select: { id: true },
    });
    const activeDeployment = await tx.deployment.findFirst({
      where: {
        serviceId: target.id,
        OR: [
          { status: { in: ["queued", "awaiting_approval", "running"] } },
          { recoveryRequired: true },
        ],
      },
      select: { id: true },
    });
    const manualAccepted = await tx.environment.findFirst({
      where: {
        serviceId: target.id,
        OR: [
          { activeDeploymentId: { not: null } },
          { acceptedDeployment: { is: { automatic: false } } },
        ],
      },
      select: { id: true },
    });
    const source = await liveSet(tx, sourceBuild.serviceId);
    const targetLive = await liveSet(tx, target.id);
    if (
      isNotReady({
        pending,
        activeDeployment,
        manualAccepted,
        source,
        targetLive,
        components: target.components,
      })
    ) {
      await tx.qualifiedReferenceRecompose.update({
        where: { sourceBuildId_targetServiceId: request },
        data: { attempts: { increment: 1 } },
      });
      return "waiting" as const;
    }
    if (source?.qualifiedBuildId == null || targetLive?.orderMajor == null)
      throw new Error("Reference readiness invariant failed");
    const producer = await tx.build.findUnique({
      where: { id: source.qualifiedBuildId },
    });
    if (
      producer === null ||
      !canonicalProducer(producer, sourceBuild.serviceId, repositoryId)
    )
      throw new DeliveryError(
        "INVALID",
        "Pinned reference producer lacks canonical CI qualification",
      );
    const outputs = await qualifiedOutputs(tx, optional, source, {
      serviceId: sourceBuild.serviceId,
      repositoryId,
    });
    if (outputs === null) {
      await tx.qualifiedReferenceRecompose.update({
        where: { sourceBuildId_targetServiceId: request },
        data: { attempts: { increment: 1 } },
      });
      return "waiting" as const;
    }
    const prior = await tx.versionSet.findUnique({
      where: {
        serviceId_triggerBuildId: {
          serviceId: target.id,
          triggerBuildId: producer.id,
        },
      },
    });
    if (prior === null) {
      const [sequence] = z
        .tuple([z.object({ value: z.number().int().positive() })])
        .parse(
          await tx.$queryRaw`SELECT nextval('"Build_registrationSequence_seq"')::int AS value`,
        );
      await composeAutomatic(tx, {
        serviceId: target.id,
        outputs,
        orderKey: { major: targetLive.orderMajor, minor: sequence.value },
        triggerBuildId: producer.id,
      });
    }
    await tx.qualifiedReferenceRecompose.update({
      where: { sourceBuildId_targetServiceId: request },
      data: { state: "done", attempts: { increment: 1 } },
    });
    return "done" as const;
  });
}

/** Bounded idempotent sweep; each failure remains pending for later diagnosis and retry. */
export async function reconcileQualifiedReferences(
  database: Database,
  repositoryId: number,
) {
  await discoverExistingReferences(database);
  const pending = await database.qualifiedReferenceRecompose.findMany({
    where: { state: "pending" },
    orderBy: [
      { updatedAt: "asc" },
      { sourceBuildId: "asc" },
      { targetServiceId: "asc" },
    ],
    take: 50,
  });
  let processed = 0;
  let waiting = 0;
  let failure: Error | undefined;
  for (const item of pending) {
    try {
      const result = await reconcileOne(
        database,
        {
          sourceBuildId: item.sourceBuildId,
          targetServiceId: item.targetServiceId,
        },
        repositoryId,
      );
      if (result === "done") processed++;
      else waiting++;
    } catch (error: unknown) {
      await database.qualifiedReferenceRecompose.updateMany({
        where: {
          sourceBuildId: item.sourceBuildId,
          targetServiceId: item.targetServiceId,
          state: "pending",
        },
        data: { attempts: { increment: 1 } },
      });
      failure ??=
        error instanceof Error
          ? error
          : new Error("Reference reconciliation failed", { cause: error });
    }
  }
  if (failure !== undefined) throw failure;
  return { processed, waiting };
}
