export type BoundedClaimFailure<T> = {
  readonly item: T;
  readonly error: unknown;
};

export type BoundedClaimBatchOptions<T> = {
  readonly items: readonly T[];
  readonly concurrency: number;
  readonly claim: (item: T, claimId: string) => Promise<boolean>;
  readonly process: (item: T, claimId: string) => Promise<number>;
  readonly onError?:
    | ((item: T, claimId: string, error: unknown) => Promise<void>)
    | undefined;
  readonly failureMessage: string;
  readonly createFailureError?:
    | ((failures: readonly BoundedClaimFailure<T>[]) => unknown)
    | undefined;
  readonly createClaimId?: (() => string) | undefined;
};

/**
 * Process candidate items in bounded chunks with an optimistic per-item claim
 * token, error checkpointing, and `Promise.allSettled` fault isolation.
 * Failures are collected and rethrown after the batch completes so one broken
 * item never starves other due work.
 */
export async function runBoundedClaimBatch<T>(
  options: BoundedClaimBatchOptions<T>,
): Promise<number> {
  const {
    items,
    concurrency,
    claim,
    process,
    onError,
    failureMessage,
    createFailureError,
    createClaimId = () => crypto.randomUUID(),
  } = options;
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError(
      `Bounded claim batch concurrency must be a positive integer (received ${String(concurrency)})`,
    );
  }
  const failures: BoundedClaimFailure<T>[] = [];
  let completed = 0;
  for (let offset = 0; offset < items.length; offset += concurrency) {
    const batch = items.slice(offset, offset + concurrency);
    const results = await Promise.allSettled(
      batch.map(async (item) => {
        const claimId = createClaimId();
        const claimed = await claim(item, claimId);
        if (!claimed) return 0;
        try {
          return await process(item, claimId);
        } catch (error) {
          if (onError !== undefined) {
            await onError(item, claimId, error);
          }
          throw error;
        }
      }),
    );
    for (const [index, result] of results.entries()) {
      if (result.status === "fulfilled") {
        completed += result.value;
      } else {
        const failedItem = batch[index];
        if (failedItem !== undefined) {
          failures.push({ item: failedItem, error: result.reason });
        }
      }
    }
  }
  if (failures.length > 0) {
    throw createFailureError === undefined
      ? new AggregateError(
          failures.map((failure) => failure.error),
          failureMessage,
        )
      : createFailureError(failures);
  }
  return completed;
}
