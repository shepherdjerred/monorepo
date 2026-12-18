import { environmentService } from "@shepherdjerred/ops-model/catalog-document-shape.ts";
import { DeliveryError } from "#domain/error.ts";
import type { Principal } from "#shared/contract.ts";
import {
  type CatalogDocument,
  CatalogDocumentSchema,
  catalogRevision,
} from "#shared/model/catalog-contract.ts";
import {
  V1_ENVIRONMENT_RENAMES,
  V1_RETIRED_ENVIRONMENTS,
} from "@shepherdjerred/ops-model/delivery-catalog/migration.ts";
import type { RecipeDefinition } from "#shared/model/recipe-contract.ts";
import { requireScope } from "#infrastructure/auth.ts";
import type { DeliveryContext } from "#infrastructure/delivery-context.ts";
import { id, type Transaction } from "#infrastructure/delivery-data.ts";
import { audit, fingerprint, lock } from "#infrastructure/delivery-records.ts";
import { carrySelections } from "./carry.ts";
import {
  environmentLifecycle,
  environmentOwned,
  holdUnrebindable,
  refuseLifecycle,
  requireUnowned,
} from "./ownership.ts";
import {
  reconcileSummary,
  declaredRevision,
  emptyResult,
  type Result,
} from "./result.ts";
import { renameEnvironments } from "./rename.ts";
import {
  reconcileReferences,
  reconcileServices,
  requireForward,
} from "./reconcile-services.ts";
import type { ReconcileMainCatalogResult } from "#shared/model/route-contract.ts";

/** The v1 environments the cutover carries onto catalog ids or retires (section 7). */
export type CatalogMigration = {
  renames: Readonly<Record<string, string>>;
  retired: readonly string[];
};
export const V1_CATALOG_MIGRATION: CatalogMigration = {
  renames: V1_ENVIRONMENT_RENAMES,
  retired: [
    ...V1_RETIRED_ENVIRONMENTS,
    "postal/prod",
    "ddns/prod",
    "gickup/prod",
    "chartmuseum/prod",
    "turbo-cache/prod",
    "gradle-build-cache/prod",
    "freshrss/prod",
    "phoenix/prod",
    "bugsink/prod",
    "tofu-posthog/prod",
  ],
};
/** The Application an environment's recipe names first; T6 is checked by the catalog. */
export function primaryApplication(
  definition: RecipeDefinition,
): string | null {
  switch (definition.kind) {
    case "kubernetes-application":
      return definition.application.name;
    case "operator-run":
      return definition.wrapped.kind === "host"
        ? null
        : primaryApplication(definition.wrapped);
    case "compound":
      for (const sub of definition.subRecipes) {
        const name = primaryApplication(sub.definition);
        if (name !== null) return name;
      }
      return null;
    case "static-site":
    case "tofu":
    case "channel":
      return null;
  }
}

/** Recipe and configuration revisions are immutable once registered (P1, F1). */
async function reconcileRevisions(
  tx: Transaction,
  document: CatalogDocument,
  result: Result,
) {
  for (const recipe of document.recipes) {
    const existing = await tx.pipeline.findUnique({ where: { id: recipe.id } });
    if (existing === null) {
      await tx.pipeline.create({
        data: { id: recipe.id, definition: recipe.definition },
      });
      result.recipes.created.push(recipe.id);
    } else if (
      fingerprint(existing.definition) === fingerprint(recipe.definition)
    )
      result.unchanged += 1;
    else
      throw new DeliveryError(
        "CONFLICT",
        `Recipe revision ${recipe.id} already holds a different definition; add a new revision (P1)`,
      );
  }
  for (const configuration of document.configurations) {
    const existing = await tx.configuration.findUnique({
      where: { id: configuration.id },
    });
    if (existing === null) {
      await tx.configuration.create({ data: configuration });
      result.configurations.created.push(configuration.id);
    } else if (
      fingerprint(existing.content) === fingerprint(configuration.content) &&
      fingerprint(existing.forwardOnly) ===
        fingerprint(configuration.forwardOnly)
    )
      result.unchanged += 1;
    else
      throw new DeliveryError(
        "CONFLICT",
        `Configuration revision ${configuration.id} already holds different content; add a new revision (F1)`,
      );
  }
}

async function retireEnvironment(
  tx: Transaction,
  environmentId: string,
  result: Result,
) {
  const row = await tx.environment.findUnique({
    where: { id: environmentId },
  });
  if (row?.lifecycle !== "active") return;
  if (await environmentOwned(tx, row)) {
    refuseLifecycle(result, { id: row.id, from: "active", to: "retired" });
    return;
  }
  if (await holdUnrebindable(tx, result, row, "retired")) return;
  await tx.environment.update({
    where: { id: environmentId },
    // Retiring moves the binding generation (E1).
    data: { lifecycle: "retired", generation: { increment: 1 } },
  });
  result.environments.retired.push(environmentId);
}

async function retireMigrationEnvironments(
  tx: Transaction,
  migration: CatalogMigration,
  result: Result,
) {
  for (const environmentId of migration.retired)
    await retireEnvironment(tx, environmentId, result);
}

async function upsertEnvironments(
  tx: Transaction,
  document: CatalogDocument,
  result: Result,
) {
  const recipes = new Map(
    document.recipes.map((recipe) => [recipe.id, recipe.definition]),
  );
  // Process non-active environments before active ones so retiring an old
  // environment frees its active-only Argo Application unique-index slot for
  // an active replacement in the same reconcile transaction (INC-119).
  const ordered = [
    ...document.environments.filter((env) => env.lifecycle !== "active"),
    ...document.environments.filter((env) => env.lifecycle === "active"),
  ];
  for (const environment of ordered) {
    const definition = recipes.get(environment.recipeRevisionId);
    if (definition === undefined)
      throw new Error(
        `Catalog recipe ${environment.recipeRevisionId} vanished`,
      );
    const declared = {
      pipelineRevisionId: environment.recipeRevisionId,
      declaredConfigurationId: environment.configurationRevisionId,
      automatic: environment.automatic,
      promotionSourceEnvironmentId:
        environment.promotionSourceEnvironmentId ?? null,
      role: environment.role,
      approvalPolicy: environment.approvalPolicy,
      durableParentId: environment.durableParent ?? null,
      application: primaryApplication(definition),
    };
    // C1: an environment the catalog omits keeps an older revision.
    const existing = await tx.environment.findUnique({
      where: { id: environment.id },
    });
    if (existing === null) {
      await tx.environment.create({
        data: {
          id: environment.id,
          serviceId: environmentService(environment.id),
          name: environment.id.slice(environment.id.indexOf("/") + 1),
          lifecycle: environment.lifecycle,
          ...declared,
          catalogRevision: result.catalogRevision,
        },
      });
      result.environments.created.push(environment.id);
      continue;
    }
    requireForward(
      `Environment ${environment.id}`,
      existing.lifecycle,
      environment.lifecycle,
    );
    const mark = result.refused.length;
    const lifecycle = await environmentLifecycle(
      tx,
      { ...existing, pipelineRevisionId: declared.pipelineRevisionId },
      environment.lifecycle,
      result,
    );
    if (
      existing.pipelineRevisionId !== declared.pipelineRevisionId ||
      existing.declaredConfigurationId !== declared.declaredConfigurationId
    )
      result.environments.rebound.push(environment.id);
    else if (
      existing.lifecycle === lifecycle &&
      fingerprint(declared) ===
        fingerprint({
          pipelineRevisionId: existing.pipelineRevisionId,
          declaredConfigurationId: existing.declaredConfigurationId,
          automatic: existing.automatic,
          promotionSourceEnvironmentId: existing.promotionSourceEnvironmentId,
          role: existing.role,
          approvalPolicy: existing.approvalPolicy,
          durableParentId: existing.durableParentId,
          application: existing.application,
        })
    )
      result.unchanged += 1;
    // Declaring a binding has no effect on any running system; only a
    // deployment moves the accepted selection (C3).
    await tx.environment.update({
      where: { id: environment.id },
      data: {
        ...declared,
        lifecycle,
        catalogRevision: declaredRevision(
          result,
          environment.id,
          mark,
          existing.catalogRevision,
        ),
      },
    });
    if (lifecycle !== "active" && existing.lifecycle === "active")
      result.environments.retired.push(environment.id);
  }
}

/**
 * C1: whatever the record holds beyond the catalog must be renamed or
 * retired explicitly. An omitted active environment is refused and stays
 * active; an omitted service retires once it holds no active environment.
 */
async function retireOmitted(
  tx: Transaction,
  document: CatalogDocument,
  result: Result,
) {
  const declared = new Set(document.environments.map((env) => env.id));
  const omitted = await tx.environment.findMany({
    where: { id: { notIn: [...declared] }, lifecycle: "active" },
    select: { id: true, serviceId: true },
    orderBy: { id: "asc" },
  });
  for (const row of omitted)
    result.refused.push({
      id: row.id,
      reason:
        "The catalog omits this active environment; rename it or retire it explicitly (C1)",
    });
  const holding = new Set(omitted.map((row) => row.serviceId));
  const services = new Set(document.services.map((service) => service.id));
  for (const row of await tx.service.findMany({
    where: { id: { notIn: [...services] }, lifecycle: "active" },
    orderBy: { id: "asc" },
  })) {
    if (holding.has(row.id)) {
      result.refused.push({
        id: row.id,
        reason:
          "The catalog omits this service while it still holds an active environment",
      });
      continue;
    }
    await requireUnowned(tx, row.id, "Retiring an omitted service");
    await tx.service.update({
      where: { id: row.id },
      data: { lifecycle: "retired", catalogRevision: result.catalogRevision },
    });
    result.services.retired.push(row.id);
  }
}

function edgeKey(edge: {
  dependentId: string;
  prerequisiteId: string;
  rule: string;
}) {
  return `${edge.dependentId}\u0000${edge.prerequisiteId}\u0000${edge.rule}`;
}

async function reconcileEdges(
  tx: Transaction,
  document: CatalogDocument,
  result: Result,
) {
  const existing = await tx.prerequisiteEdge.findMany();
  const before = new Set(existing.map((edge) => edgeKey(edge)));
  const rows = document.edges.map((edge) => ({
    dependentId: edge.dependent,
    prerequisiteId: edge.prerequisite,
    rule: edge.rule,
  }));
  await tx.prerequisiteEdge.deleteMany({});
  await tx.prerequisiteEdge.createMany({ data: rows });
  const kept = rows.filter((row) => before.has(edgeKey(row))).length;
  result.edges = rows.length - kept;
  result.unchanged += kept;
}

function parseCatalogInput(raw: unknown): CatalogDocument {
  const parsed = CatalogDocumentSchema.safeParse(raw);
  if (!parsed.success)
    throw new DeliveryError(
      "INVALID",
      `Catalog document is invalid: ${parsed.error.issues
        .slice(0, 5)
        .map((issue) => issue.message)
        .join("; ")}`,
    );
  return parsed.data;
}

async function applyCatalogTransaction(options: {
  tx: Transaction;
  document: CatalogDocument;
  actor: Principal;
  migration: CatalogMigration;
  result: Result;
  extraAudit?: Record<string, unknown>;
}) {
  const { tx, document, actor, migration, result, extraAudit } = options;
  const refusedComponentServices = await reconcileServices(
    tx,
    document,
    result,
  );
  await reconcileReferences(tx, document, result, refusedComponentServices);
  await reconcileRevisions(tx, document, result);
  await renameEnvironments(tx, migration.renames, result);
  await retireMigrationEnvironments(tx, migration, result);
  await upsertEnvironments(tx, document, result);
  await carrySelections(tx, document, result, actor);
  await retireOmitted(tx, document, result);
  await reconcileEdges(tx, document, result);
  await audit(tx, actor, {
    action: "catalog.reconciled",
    entityId: result.catalogRevision,
    requestId: id(),
    metadata: extraAudit === undefined ? result : { ...result, ...extraAudit },
  });
}

/**
 * Make the record agree with one catalog document: services and their
 * component lists, references, immutable recipe and configuration
 * revisions, environments and their declared bindings, and edges. Nothing
 * here starts a deployment (C3).
 */
export async function reconcileCatalog(
  this: DeliveryContext,
  raw: unknown,
  actor: Principal,
  migration: CatalogMigration = V1_CATALOG_MIGRATION,
) {
  requireScope(actor, "admin");
  const document = parseCatalogInput(raw);
  const result = emptyResult(await catalogRevision(document));
  await this.database.$transaction(
    async (tx) => {
      // Serialised with admission so a lineage change cannot race a claim.
      await lock(tx, "delivery:claim");
      await lock(tx, "catalog");
      await applyCatalogTransaction({ tx, document, actor, migration, result });
    },
    { timeout: 120_000 },
  );
  return result;
}

/**
 * Reconcile a verified `main` push pipeline's catalog monotonically under the
 * singleton `CatalogState` watermark (AI-428). Stale retries (`pipelineNumber <
 * lastReconciledPipelineNumber`) return idempotent `skipped-stale` without
 * reverting bindings, edges, or lineage.
 */
export async function reconcileMainCatalog(
  this: DeliveryContext,
  input: {
    raw: unknown;
    pipeline: { pipelineNumber: number; commitSha: string };
    migration?: CatalogMigration;
  },
  actor: Principal,
): Promise<ReconcileMainCatalogResult> {
  if (!actor.scopes.includes("admin")) requireScope(actor, "reconcile-catalog");
  const { raw, pipeline, migration = V1_CATALOG_MIGRATION } = input;
  const document = parseCatalogInput(raw);
  const result = emptyResult(await catalogRevision(document));
  return this.database.$transaction(
    async (tx): Promise<ReconcileMainCatalogResult> => {
      await lock(tx, "delivery:claim");
      await lock(tx, "catalog");
      const state = await tx.catalogState.findUnique({ where: { id: "main" } });
      if (
        state !== null &&
        pipeline.pipelineNumber < state.lastReconciledPipelineNumber
      ) {
        return {
          status: "skipped-stale",
          pipelineNumber: pipeline.pipelineNumber,
          commitSha: pipeline.commitSha,
          lastReconciledPipelineNumber: state.lastReconciledPipelineNumber,
          lastReconciledCommitSha: state.lastReconciledCommitSha,
          lastCatalogRevision: state.lastCatalogRevision,
        };
      }
      await applyCatalogTransaction({
        tx,
        document,
        actor,
        migration,
        result,
        extraAudit: {
          pipelineNumber: pipeline.pipelineNumber,
          commitSha: pipeline.commitSha,
        },
      });
      await tx.catalogState.upsert({
        where: { id: "main" },
        create: {
          id: "main",
          lastReconciledPipelineNumber: pipeline.pipelineNumber,
          lastReconciledCommitSha: pipeline.commitSha,
          lastCatalogRevision: result.catalogRevision,
        },
        update: {
          lastReconciledPipelineNumber: pipeline.pipelineNumber,
          lastReconciledCommitSha: pipeline.commitSha,
          lastCatalogRevision: result.catalogRevision,
        },
      });
      return {
        status: "reconciled",
        pipelineNumber: pipeline.pipelineNumber,
        commitSha: pipeline.commitSha,
        ...reconcileSummary(result),
      };
    },
    { timeout: 120_000 },
  );
}
