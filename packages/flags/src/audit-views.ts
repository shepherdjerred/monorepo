import {
  flagDeploymentForSelector,
  flagDeployments,
  type FlagDeployment,
} from "@shepherdjerred/feature-flags/deployments.ts";
import { retiredKeysForDeployment } from "@shepherdjerred/feature-flags/flags-reconcile.ts";
import type {
  FlagsArchiveResponse,
  FlagsExceptionMetadata,
  FlagsExceptionsResponse,
  FlagsHistoryResponse,
  FlagsMetadataResponse,
} from "@shepherdjerred/feature-flags/flags-wire.ts";
import {
  managedFlagInventory,
  materializeManagedNamespaceEnvironment,
} from "@shepherdjerred/feature-flags/managed-flag-inventory.ts";
import type {
  DefaultOffException,
  ManagedFlag,
} from "@shepherdjerred/feature-flags/managed-flag-schema.ts";
import { projectDeploymentFlags } from "@shepherdjerred/feature-flags/project-deployment.ts";
import { classifyFlagBoolean } from "@shepherdjerred/feature-flags/rollout-state.ts";
import type { FlagAuditEntry } from "./audit.ts";
import { legacyFlagDate } from "./legacy-flag-dates.ts";
import type { FlagsRepository } from "./repository.ts";
import type { DeploymentDocument } from "./store-shared.ts";

type ArchiveFlag = FlagsArchiveResponse["deployments"][number]["flags"][number];
type MetadataFlag = FlagsMetadataResponse["flags"][number];

const inventoryByKey = new Map(
  managedFlagInventory.flags.map((flag) => [flag.key, flag]),
);

function deploymentById(id: string): FlagDeployment | undefined {
  return flagDeployments.find((deployment) => deployment.id === id);
}

function toWireException(entry: DefaultOffException): FlagsExceptionMetadata {
  return {
    status: entry.status,
    reason: entry.reason,
    ...(entry.issue === undefined ? {} : { issue: entry.issue }),
    ...("enableWhen" in entry && entry.enableWhen !== undefined
      ? { enableWhen: entry.enableWhen }
      : {}),
    ...("reviewBy" in entry && entry.reviewBy !== undefined
      ? { reviewBy: entry.reviewBy }
      : {}),
    ...("whereToTest" in entry && entry.whereToTest !== undefined
      ? { whereToTest: entry.whereToTest }
      : {}),
    ...("experimentId" in entry && entry.experimentId !== undefined
      ? { experimentId: entry.experimentId }
      : {}),
  };
}

function scopedExceptionFor(
  flag: ManagedFlag | undefined,
  stage: string | undefined,
): FlagsExceptionMetadata | undefined {
  if (stage === undefined || flag?.type !== "boolean") return undefined;
  const entry = flag.defaultOffExceptions?.find(
    (candidate) => candidate.environment === stage,
  );
  return entry === undefined ? undefined : toWireException(entry);
}

export async function historyView(
  store: FlagsRepository,
  deploymentId: string,
  key: string,
  page: { readonly before?: number | undefined; readonly limit: number },
): Promise<FlagsHistoryResponse> {
  const [{ entries, nextBefore }, startedAt] = await Promise.all([
    store.audit.history(deploymentId, key, page),
    store.audit.startedAt(),
  ]);
  return {
    entries: entries.map((entry) => ({
      id: entry.id,
      at: entry.at.toISOString(),
      action: entry.action,
      actor: { kind: entry.actor.kind, id: entry.actor.id },
      revisionAfter: entry.revisionAfter,
      before: entry.before,
      after: entry.after,
    })),
    nextBefore,
    auditStartedAt: startedAt.toISOString(),
  };
}

async function createdAtFor(
  store: FlagsRepository,
  deploymentId: string,
  key: string,
): Promise<Pick<MetadataFlag, "createdAt" | "createdAtBasis">> {
  const recorded = await store.audit.createdAt(deploymentId, key);
  if (recorded !== undefined) {
    return { createdAt: recorded.toISOString(), createdAtBasis: "recorded" };
  }
  const legacy = legacyFlagDate(key);
  if (legacy === undefined)
    return { createdAt: null, createdAtBasis: "unknown" };
  return {
    createdAt: legacy.date.toISOString(),
    createdAtBasis: legacy.onOrBefore ? "on-or-before" : "first-declared",
  };
}

/** Inventory metadata, added time and last change for every live key. */
export async function metadataView(
  store: FlagsRepository,
  document: DeploymentDocument,
): Promise<FlagsMetadataResponse> {
  const deployment = deploymentById(document.id);
  const declared = new Set(
    deployment === undefined
      ? []
      : projectDeploymentFlags(deployment).map((flag) => flag.key),
  );
  const [startedAt, flags] = await Promise.all([
    store.audit.startedAt(),
    Promise.all(
      document.flags.map(async (flag) => {
        const inventory = inventoryByKey.get(flag.key);
        const exception = scopedExceptionFor(inventory, deployment?.stage);
        const [last, created] = await Promise.all([
          store.audit.lastChange(document.id, flag.key),
          createdAtFor(store, document.id, flag.key),
        ]);
        return {
          key: flag.key,
          ...(inventory === undefined
            ? {}
            : {
                purpose: inventory.purpose,
                owner: inventory.owner,
                namespace: inventory.namespace,
                source: inventory.source,
              }),
          declared: declared.has(flag.key),
          ...(exception === undefined ? {} : { exception }),
          ...created,
          lastChangedAt: last?.at.toISOString() ?? null,
          lastChangedBy:
            last === undefined
              ? null
              : { kind: last.actor.kind, id: last.actor.id },
        };
      }),
    ),
  ]);
  return {
    deployment: document.id,
    auditStartedAt: startedAt.toISOString(),
    flags,
  };
}

function recordedArchiveFlag(entry: FlagAuditEntry): ArchiveFlag {
  return {
    key: entry.key,
    retiredAt: entry.at.toISOString(),
    retiredBy: { kind: entry.actor.kind, id: entry.actor.id },
    final: entry.before,
    revision: entry.revisionAfter,
    basis: "recorded",
  };
}

/**
 * Retired keys per deployment: audit-recorded retirements, plus keys that
 * `retiredFlagDeclarations` retires from a stored deployment and that were
 * deleted before the audit trail (no retire row, final value not recorded).
 */
export async function archiveView(
  store: FlagsRepository,
): Promise<FlagsArchiveResponse> {
  const byDeployment = new Map<string, ArchiveFlag[]>();
  for (const entry of await store.audit.archive()) {
    const flags = byDeployment.get(entry.deploymentId) ?? [];
    flags.push(recordedArchiveFlag(entry));
    byDeployment.set(entry.deploymentId, flags);
  }
  for (const deployment of flagDeployments) {
    const document = await store.document(deployment.id);
    if (document === undefined) continue;
    const live = new Set(document.flags.map((flag) => flag.key));
    const flags = byDeployment.get(deployment.id) ?? [];
    const recorded = new Set(flags.map((flag) => flag.key));
    for (const key of retiredKeysForDeployment(deployment)) {
      if (live.has(key) || recorded.has(key)) continue;
      flags.push({
        key,
        retiredAt: null,
        retiredBy: null,
        final: null,
        revision: null,
        basis: "declared-retired",
      });
    }
    if (flags.length > 0) byDeployment.set(deployment.id, flags);
  }
  return {
    deployments: [...byDeployment]
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([id, flags]) => ({
        id,
        flags: flags.toSorted((left, right) =>
          left.key.localeCompare(right.key),
        ),
      })),
  };
}

/**
 * Declared default-off / targeted exceptions across every active deployment,
 * paired with live state and sibling beta state when a beta deployment exists.
 */
export async function exceptionsView(
  store: FlagsRepository,
): Promise<FlagsExceptionsResponse> {
  const documents = new Map<string, DeploymentDocument | undefined>(
    await Promise.all(
      flagDeployments.map(
        async (deployment) =>
          [deployment.id, await store.document(deployment.id)] as const,
      ),
    ),
  );
  const items: FlagsExceptionsResponse["items"] = [];
  for (const deployment of flagDeployments) {
    const liveDoc = documents.get(deployment.id);
    const liveByKey = new Map(
      (liveDoc?.flags ?? []).map((flag) => [flag.key, flag]),
    );
    const betaDeployment =
      deployment.stage === "beta"
        ? undefined
        : flagDeploymentForSelector(deployment.catalog, "beta");
    const betaLiveByKey =
      betaDeployment === undefined
        ? undefined
        : new Map(
            (documents.get(betaDeployment.id)?.flags ?? []).map((flag) => [
              flag.key,
              flag,
            ]),
          );
    const declared = materializeManagedNamespaceEnvironment(
      managedFlagInventory,
      deployment.stage,
      deployment.catalog,
    );
    for (const flag of declared) {
      const exception = scopedExceptionFor(flag, deployment.stage);
      if (exception === undefined) continue;
      items.push({
        deployment: deployment.id,
        catalog: deployment.catalog,
        stage: deployment.stage,
        key: flag.key,
        purpose: flag.purpose,
        owner: flag.owner,
        liveState: classifyFlagBoolean(liveByKey.get(flag.key)),
        betaState:
          betaLiveByKey === undefined
            ? null
            : classifyFlagBoolean(betaLiveByKey.get(flag.key)),
        exception,
      });
    }
  }
  items.sort(
    (left, right) =>
      left.deployment.localeCompare(right.deployment) ||
      left.key.localeCompare(right.key),
  );
  return { items };
}
