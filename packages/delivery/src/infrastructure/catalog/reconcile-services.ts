import { LifecycleSchema } from "@shepherdjerred/ops-model/catalog-document-shape.ts";
import { DeliveryError } from "#domain/error.ts";
import {
  type CatalogDocument,
  serviceLineage,
} from "#shared/model/catalog-contract.ts";
import type { Transaction } from "#infrastructure/delivery-data.ts";
import { fingerprint } from "#infrastructure/delivery-records.ts";
import {
  holdUnrebindableService,
  holdUnremovableService,
  refuseLifecycle,
  serviceOwned,
  serviceSelfHosted,
} from "./ownership.ts";
import { declaredRevision, type Result } from "./result.ts";

type Lifecycle = "active" | "retired" | "removed";
const LIFECYCLE_RANK = new Map<string, number>([
  ["active", 0],
  ["retired", 1],
  ["removed", 2],
]);

/** Lifecycle moves forward only (4.2, 4.10). */
export function requireForward(entity: string, from: string, to: Lifecycle) {
  const before = LIFECYCLE_RANK.get(from);
  if (before === undefined)
    throw new DeliveryError(
      "INVALID",
      `${entity} has unknown lifecycle ${from}`,
    );
  if ((LIFECYCLE_RANK.get(to) ?? 0) < before)
    throw new DeliveryError(
      "CONFLICT",
      `${entity} cannot move from ${from} back to ${to}`,
    );
}

async function resolveServiceLifecycle(
  tx: Transaction,
  service: CatalogDocument["services"][number],
  existingLifecycle: string,
  result: Result,
): Promise<Lifecycle> {
  if (existingLifecycle === service.lifecycle) return service.lifecycle;
  if (await serviceOwned(tx, service.id)) {
    refuseLifecycle(result, {
      id: service.id,
      from: existingLifecycle,
      to: service.lifecycle,
    });
    return LifecycleSchema.parse(existingLifecycle);
  }
  const held =
    (await holdUnrebindableService(
      tx,
      result,
      service.id,
      service.lifecycle,
    )) ||
    (service.lifecycle === "removed" &&
      (await holdUnremovableService(tx, result, service.id)));
  return held ? LifecycleSchema.parse(existingLifecycle) : service.lifecycle;
}

async function reconcileServiceLineage(options: {
  tx: Transaction;
  serviceId: string;
  existingLineage: string;
  nextLineage: string;
  result: Result;
}): Promise<boolean> {
  const { tx, serviceId, existingLineage, nextLineage, result } = options;
  if (existingLineage === nextLineage) return false;
  if (await serviceOwned(tx, serviceId)) {
    // S3/C4: record a structured refusal instead of aborting the whole
    // catalog transaction for unrelated new services.
    result.refused.push({
      id: serviceId,
      reason: `A component-list change is refused while a deployment of ${serviceId} is owned or recovery-required (C4, S3)`,
    });
    return true;
  }
  // A component-list change starts a new lineage and moves every
  // environment's binding generation (C4, E1, S1).
  await tx.environment.updateMany({
    where: { serviceId },
    data: { generation: { increment: 1 } },
  });
  result.services.lineageChanged.push(serviceId);
  return false;
}

export async function reconcileServices(
  tx: Transaction,
  document: CatalogDocument,
  result: Result,
): Promise<Set<string>> {
  const refusedComponentServices = new Set<string>();
  for (const service of document.services) {
    const lineage = await serviceLineage(
      service.components.map((component) => component.name),
    );
    const data = {
      lifecycle: service.lifecycle,
      selfHosted: service.selfHosted,
      group: service.group,
      components: service.components,
      lineage,
      catalogRevision: result.catalogRevision,
    };
    const existing = await tx.service.findUnique({ where: { id: service.id } });
    if (existing === null) {
      await tx.service.create({ data: { id: service.id, ...data } });
      result.services.created.push(service.id);
      continue;
    }
    const { catalogRevision: _revision, ...declared } = data;
    const mark = result.refused.length;
    if (
      fingerprint(declared) ===
      fingerprint({
        lifecycle: existing.lifecycle,
        selfHosted: existing.selfHosted,
        group: existing.group,
        components: existing.components,
        lineage: existing.lineage,
      })
    )
      result.unchanged += 1;
    requireForward(
      `Service ${service.id}`,
      existing.lifecycle,
      service.lifecycle,
    );
    const lifecycle = await resolveServiceLifecycle(
      tx,
      service,
      existing.lifecycle,
      result,
    );
    const componentChangeRefused = await reconcileServiceLineage({
      tx,
      serviceId: service.id,
      existingLineage: existing.lineage,
      nextLineage: lineage,
      result,
    });
    if (componentChangeRefused) refusedComponentServices.add(service.id);
    const selfHosted = await serviceSelfHosted(
      tx,
      existing,
      service.selfHosted,
      result,
    );
    await tx.service.update({
      where: { id: service.id },
      data: {
        lifecycle,
        selfHosted,
        group: service.group,
        ...(componentChangeRefused
          ? {}
          : { components: service.components, lineage }),
        catalogRevision: declaredRevision(
          result,
          service.id,
          mark,
          existing.catalogRevision,
        ),
      },
    });
  }
  return refusedComponentServices;
}

export async function reconcileReferences(
  tx: Transaction,
  document: CatalogDocument,
  result: Result,
  refusedComponentServices: ReadonlySet<string>,
) {
  await tx.componentReference.deleteMany(
    refusedComponentServices.size === 0
      ? undefined
      : { where: { serviceId: { notIn: [...refusedComponentServices] } } },
  );
  const rows = document.services
    .filter((service) => !refusedComponentServices.has(service.id))
    .flatMap((service) =>
      service.components.flatMap((component) =>
        component.source === undefined
          ? []
          : [
              {
                serviceId: service.id,
                component: component.name,
                sourceServiceId: component.source.service,
                sourceComponent: component.source.component,
                mode: component.source.mode,
                sourceEnvironment: component.source.environment ?? null,
              },
            ],
      ),
    );
  await tx.componentReference.createMany({ data: rows });
  result.references = rows.length;
}
