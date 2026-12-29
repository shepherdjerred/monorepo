import { forwardOnlyValue } from "@shepherdjerred/ops-model/catalog-document-shape.ts";
import { DeliveryError } from "#domain/error.ts";
import {
  type ConfigurationRevision,
  PipelineRevisionSchema,
  type StoredRecipeDefinition,
} from "#shared/contract.ts";
import type { RollbackCandidate } from "#shared/model/selection-contract.ts";
import { pointsOfNoReturn } from "#shared/model/recipe-view.ts";
import type { Database } from "#infrastructure/database.ts";
import {
  configurationRevision,
  type Transaction,
} from "#infrastructure/delivery-data.ts";
import { required, wire } from "#infrastructure/delivery-records.ts";
import { expiredArchives } from "#infrastructure/artifact-retention/references.ts";
import { ACCEPTING_KINDS } from "./source-acceptance.ts";
import { selectionOf } from "./views.ts";

function compareVersions(left: string, right: string): number {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

async function recipe(
  tx: Transaction | Database,
  recipeId: string,
): Promise<StoredRecipeDefinition> {
  return PipelineRevisionSchema.parse(
    wire(
      required(
        await tx.pipeline.findUnique({ where: { id: recipeId } }),
        "Recipe revision",
      ),
    ),
  ).definition;
}

/** Revisions are immutable. Repeated acceptances can share the same inputs. */
function cachedById<T>(read: (id: string) => Promise<T>) {
  const cache = new Map<string, Promise<T>>();
  return (id: string): Promise<T> => {
    const result = cache.get(id) ?? read(id);
    cache.set(id, result);
    return result;
  };
}

/** A forwardOnly key the candidate would lower relative to the accepted selection (F3). */
function loweredForwardOnly(
  candidate: ConfigurationRevision,
  accepted: ConfigurationRevision,
): string | null {
  for (const key of accepted.forwardOnly) {
    const current = forwardOnlyValue(accepted.content, key);
    const restored = forwardOnlyValue(candidate.content, key);
    if (
      current !== undefined &&
      (restored === undefined || compareVersions(restored, current) < 0)
    )
      return `would lower forwardOnly ${key} from ${current} to ${restored ?? "nothing"}`;
  }
  return null;
}

type AcceptedRow = {
  id: string;
  kind: string;
  versionSetRevisionId: string;
  pipelineRevisionId: string;
  configurationId: string;
  finishedAt: Date | null;
};

/** A pointOfNoReturn step any acceptance after the candidate executed (D9). */
function pointOfNoReturnScan(
  accepted: AcceptedRow[],
  readRecipe: (id: string) => Promise<StoredRecipeDefinition>,
) {
  let checked = 0;
  let crossing: string | null = null;
  return async (index: number): Promise<string | null> => {
    if (crossing !== null) return crossing;
    // Candidate indices increase, so scan only the part of the prefix we
    // haven't checked. Keep the newest crossing as the reason for older rows.
    for (const row of accepted.slice(checked, index)) {
      const crossed = pointsOfNoReturn(
        await readRecipe(row.pipelineRevisionId),
      );
      if (crossed.length === 0) continue;
      crossing = `deployment ${row.id} crossed point of no return ${crossed.join(", ")}`;
      break;
    }
    checked = index;
    return crossing;
  };
}

/**
 * The environment's previously accepted selections, newest first, each
 * marked eligible or excluded with its reason (D9): a forwardOnly
 * configuration key it would lower, a pointOfNoReturn step crossed since,
 * a forwardOnly channel, or an archive retention no longer keeps (A6).
 */
export async function rollbackCandidates(
  tx: Transaction | Database,
  environmentId: string,
  rollbackWindowDays: number,
): Promise<RollbackCandidate[]> {
  const environment = required(
    await tx.environment.findUnique({ where: { id: environmentId } }),
    "Environment",
  );
  const accepted: AcceptedRow[] = await tx.deployment.findMany({
    where: {
      environmentId,
      status: "succeeded",
      kind: { in: ACCEPTING_KINDS },
    },
    select: {
      id: true,
      kind: true,
      versionSetRevisionId: true,
      pipelineRevisionId: true,
      configurationId: true,
      finishedAt: true,
    },
    orderBy: [{ finishedAt: "desc" }, { createdAt: "desc" }],
  });
  const current = accepted.find(
    (row) => row.id === environment.acceptedDeploymentId,
  );
  const expired = await expiredArchives(tx, {
    rollbackWindowDays,
    setIds: accepted.map((row) => row.versionSetRevisionId),
  });
  const readRecipe = cachedById((id) => recipe(tx, id));
  const readConfiguration = cachedById((id) => configurationRevision(tx, id));
  const scanCrossings = pointOfNoReturnScan(accepted, readRecipe);
  const candidates: RollbackCandidate[] = [];
  for (const [index, row] of accepted.entries()) {
    // Retired v1 platform history and pre-revision legacy rows froze no model
    // Selection (4.9); omit them while scanning every accepted row
    // so pointOfNoReturn crossings remain enforced (D9).
    const selection = selectionOf(row);
    if (selection === null) continue;
    // The accepted selection is itself a rollback source: restoring it
    // re-asserts the frozen inputs after a failed or drifted target.
    const currentRecipe =
      current === undefined
        ? undefined
        : await readRecipe(current.pipelineRevisionId);
    const reason =
      currentRecipe?.kind === "channel" && currentRecipe.forwardOnly
        ? "the channel is forwardOnly and offers no rollback"
        : ((current === undefined
            ? null
            : loweredForwardOnly(
                await readConfiguration(row.configurationId),
                await readConfiguration(current.configurationId),
              )) ??
          (await scanCrossings(index)) ??
          expired.get(row.versionSetRevisionId) ??
          null);
    candidates.push({
      deploymentId: row.id,
      selection,
      acceptedAt: (row.finishedAt ?? new Date(0)).toISOString(),
      eligible: reason === null,
      reason,
    });
  }
  return candidates;
}

/** Refuses a rollback the candidates exclude, stating why (D9). */
export async function requireRollbackCandidate(
  tx: Transaction,
  input: {
    environmentId: string;
    deploymentId: string;
    rollbackWindowDays: number;
  },
) {
  const { environmentId, deploymentId, rollbackWindowDays } = input;
  const candidates = await rollbackCandidates(
    tx,
    environmentId,
    rollbackWindowDays,
  );
  const candidate = candidates.find(
    (entry) => entry.deploymentId === deploymentId,
  );
  if (candidate === undefined)
    throw new DeliveryError(
      "INVALID",
      `Deployment ${deploymentId} was never accepted in ${environmentId}; only previously accepted selections are rollback sources (V2)`,
    );
  if (!candidate.eligible)
    throw new DeliveryError(
      "INVALID",
      `Rollback to ${deploymentId} is excluded: ${candidate.reason ?? "no reason"}`,
    );
}
