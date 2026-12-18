/**
 * How `argocd.ts` parameterises the ArgoCD sync operations it starts: the
 * wait budget of a `release-root` child sync, and the retry every
 * `sync-managed` operation carries. Both stay dependency-free, so the module
 * ships in every image that copies `argocd.ts` without pulling more source.
 */

/**
 * Wait budget for one child sync in `release-root`. Children whose Argo
 * operation legitimately outlasts the pipeline `--timeout` carry a floor in
 * `floors` (Temporal's schema migration and Scout's cold report-lake startup).
 * Waiting the default budget declares failure while startup is still within
 * the workload's own deadline. A floor is a minimum, never a ceiling: a higher
 * global default still wins, so raising `--timeout` keeps working and each
 * entry only documents what its child cannot complete without.
 *
 * This module stays dependency-free on purpose: the linted scripts tree
 * cannot relatively import the shared budgets module across the package
 * boundary, so `argocd.ts` (which already does) builds the floors map from
 * the workload budgets and passes it in.
 */
export function childSyncTimeoutSeconds(
  appName: string,
  defaultTimeoutSeconds: number,
  floors: ReadonlyMap<string, number>,
): number {
  const floor = floors.get(appName) ?? defaultTimeoutSeconds;
  return Math.max(defaultTimeoutSeconds, floor);
}

/**
 * ArgoCD's native retry for a failed sync operation, as the `retryStrategy` of
 * the sync request (`ApplicationSyncRequest.retryStrategy`). ArgoCD copies it
 * into `operation.retry` and, when an attempt ends `Failed` or `Error`, puts
 * the same operation back to `Running`, increments
 * `status.operationState.retryCount`, waits the backoff and runs the sync
 * again. `refresh` is omitted (false), so every attempt applies the operation's
 * own pinned revision, never a newer one.
 */
export type SyncRetry = {
  readonly limit: number;
  readonly backoff: {
    readonly duration: string;
    readonly factor: number;
    readonly maxDuration: string;
  };
};

/**
 * The options every `sync-managed` operation carries: the command waits for
 * the operation to finish, and ArgoCD retries a failed attempt itself.
 *
 * Without the retry, a transient Kubernetes API failure inside ArgoCD (INC-147:
 * "failed to discover server resources for group version ... Client.Timeout
 * exceeded" while the apiserver itself answered in milliseconds) failed the
 * operation part-way through its waves: earlier objects applied, later ones
 * never did, and the owning Delivery deployment needed recovery whose readers
 * could not prove the half-applied pool.
 *
 * A retry is the same operation, not a new request: `app.operation` keeps its
 * `info` (request and operation UUIDs, revision), and the phase stays
 * `Running` between attempts, so every ownership reader still observes exactly
 * one owned operation and accepts it only at `Succeeded`. Every attempt applies
 * the same revision and sync options; hooks use `BeforeHookCreation`, so a
 * retried hook Job is recreated. A failure that persists ends `Failed` after
 * the last attempt with "(retried 3 times)", and a caller that terminates the
 * operation stops further attempts. ArgoCD waits
 * `duration * factor^retryCount` before each attempt, capped at
 * `maxDuration` (about 10, 20 and 40 seconds here), which every caller's wait
 * budget (at least 1200 seconds) absorbs.
 */
export const MANAGED_SYNC = {
  waitForCompletion: true,
  retry: {
    limit: 3,
    backoff: { duration: "5s", factor: 2, maxDuration: "1m" },
  },
} as const satisfies { waitForCompletion: true; retry: SyncRetry };
