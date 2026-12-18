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
