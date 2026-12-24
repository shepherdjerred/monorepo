import {
  RETENTION_BUCKET,
  type ArtifactRetentionDecision,
  type EvaluateArtifactRetention,
} from "@shepherdjerred/delivery/artifact-retention-contract";
import type {
  ArtifactRetentionPlan,
  ArtifactRetentionPolicyView,
  DeleteBatchResult,
  ListedArchive,
  ObjectCount,
} from "#shared/delivery-artifact-retention/types.ts";

/** Strict reads: an implementation throws rather than fill in a gap. */
export type RetentionStore = {
  list: (token: string | undefined) => Promise<{
    objects: ListedArchive[];
    nextToken: string | undefined;
  }>;
  head: (key: string) => Promise<ListedArchive>;
  /**
   * Deletes one object if its ETag is still the listed one, checked and deleted
   * under the store's lock on that key.
   */
  delete: (object: ListedArchive) => Promise<"deleted" | "changed">;
};

export type RetentionDependencies = {
  store: RetentionStore;
  evaluate: (
    request: EvaluateArtifactRetention,
  ) => Promise<ArtifactRetentionDecision>;
  policy: () => Promise<ArtifactRetentionPolicyView>;
  signal?: AbortSignal;
};

export function count(objects: readonly { size: number }[]): ObjectCount {
  return {
    objects: objects.length,
    bytes: objects.reduce((total, { size }) => total + size, 0),
  };
}

async function listBucket({
  store,
  signal,
}: RetentionDependencies): Promise<Map<string, ListedArchive>> {
  const listed = new Map<string, ListedArchive>();
  const tokens = new Set<string>();
  let token: string | undefined;
  do {
    signal?.throwIfAborted();
    const page = await store.list(token);
    for (const object of page.objects) {
      if (listed.has(object.key))
        throw new Error(`${RETENTION_BUCKET} listed ${object.key} twice`);
      listed.set(object.key, object);
    }
    token = page.nextToken;
    if (token !== undefined && tokens.has(token))
      throw new Error(`${RETENTION_BUCKET} listing repeated a page`);
    if (token !== undefined) tokens.add(token);
  } while (token !== undefined);
  if (listed.size === 0)
    throw new Error(`${RETENTION_BUCKET} listing is empty`);
  return listed;
}

const described = ({ key, size, lastModified }: ListedArchive) => ({
  key,
  size,
  lastModified,
});

function withinCaps(
  candidates: readonly ListedArchive[],
  policy: ArtifactRetentionPolicyView,
): ListedArchive[] {
  const selected: ListedArchive[] = [];
  let bytes = 0;
  for (const candidate of candidates) {
    bytes += candidate.size;
    if (selected.length >= policy.maxDeletes || bytes > policy.maxDeleteBytes)
      break;
    selected.push(candidate);
  }
  return selected;
}

/** List the whole bucket, ask Delivery what it still needs, apply the caps. */
export async function planRetention(
  dryRun: boolean,
  dependencies: RetentionDependencies,
): Promise<ArtifactRetentionPlan> {
  const policy = await dependencies.policy();
  const listingStartedAt = new Date().toISOString();
  const listed = await listBucket(dependencies);
  const decision = await dependencies.evaluate({
    scope: "inventory",
    listingStartedAt,
    objects: [...listed.values()].map((object) => described(object)),
  });
  const candidates = decision.candidates.map(({ key }) => {
    const object = listed.get(key);
    if (object === undefined)
      throw new Error(`Delivery proposed unlisted object ${key}`);
    return object;
  });
  return {
    policy,
    mode: dryRun ? "report" : policy.mode,
    evaluatedAt: decision.evaluatedAt,
    minimumAgeDays: decision.minimumAgeDays,
    rollbackWindowDays: decision.rollbackWindowDays,
    blocked: decision.blocked,
    totals: decision.totals,
    candidates: count(candidates),
    selected: decision.blocked.length > 0 ? [] : withinCaps(candidates, policy),
  };
}

const NOTHING: ObjectCount = { objects: 0, bytes: 0 };

function stopped(reason: string, failed = false): DeleteBatchResult {
  return { ...NOTHING, stopped: { reason, failed } };
}

/** S3 headers carry whole seconds; a listing may carry milliseconds. */
function seconds(timestamp: string): number {
  return Math.floor(Date.parse(timestamp) / 1000);
}

function unchanged(listed: ListedArchive, current: ListedArchive): boolean {
  return (
    current.size === listed.size &&
    current.etag === listed.etag &&
    seconds(current.lastModified) === seconds(listed.lastModified)
  );
}

/**
 * Delete one batch, all or nothing up to the first delete request. Delivery
 * re-reads every reference and each object is read again first: a new
 * reference, a changed object, a refusal or any read error deletes nothing.
 * The object reads come last because a publisher that reuses an archive
 * refreshes it before it registers it. A refresh that lands even later changes
 * the ETag, so the conditional delete refuses it.
 */
export async function deleteRetentionBatch(
  batch: readonly ListedArchive[],
  dependencies: RetentionDependencies,
): Promise<DeleteBatchResult> {
  const { store, signal } = dependencies;
  const decision = await dependencies.evaluate({
    scope: "recheck",
    objects: batch.map((object) => described(object)),
  });
  if (decision.blocked.length > 0)
    return stopped(
      `Delivery refused the recheck: ${decision.blocked.join("; ")}`,
      true,
    );
  const deletable = new Set(decision.candidates.map(({ key }) => key));
  const retained = batch.find(({ key }) => !deletable.has(key));
  if (retained !== undefined)
    return stopped(`Delivery now retains ${retained.key}`);
  // Re-read per batch, so setting the flag back stops a run within one batch.
  const { mode } = await dependencies.policy();
  if (mode !== "delete") return stopped("the mode flag left delete");
  const current = await Promise.all(batch.map(({ key }) => store.head(key)));
  const changed = batch.find((object, at) => {
    const now = current[at];
    return now === undefined || !unchanged(object, now);
  });
  if (changed !== undefined)
    return stopped(`${changed.key} changed since it was listed`);
  const deleted: ListedArchive[] = [];
  for (const object of batch) {
    signal?.throwIfAborted();
    let outcome: "deleted" | "changed";
    try {
      outcome = await store.delete(object);
    } catch (error: unknown) {
      return {
        ...count(deleted),
        stopped: {
          reason: `SeaweedFS confirmed ${String(deleted.length)} of ${String(batch.length)} deletes, then failed ${object.key}: ${error instanceof Error ? error.message : String(error)}`,
          failed: true,
        },
      };
    }
    if (outcome === "changed")
      return {
        ...count(deleted),
        stopped: {
          reason: `${object.key} was no longer the listed object when its delete arrived`,
          failed: false,
        },
      };
    deleted.push(object);
  }
  return count(deleted);
}
