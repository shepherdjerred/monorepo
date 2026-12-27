export type FinishedUpload = {
  readonly results: number;
  readonly durationMs: number;
  readonly failed: boolean;
};

/** An upload that the backfill should stop for. */
type TroubledUpload = { readonly at: string; readonly reason: string };

/**
 * Remembers the last upload that failed or was slow, so the backfill can stop.
 *
 * The limit is 3 seconds plus a quarter of a millisecond per result. None of
 * the 249 uploads measured on 25 and 26 December 2026 reached it.
 */
export function createUploadWatch(now: () => Date = () => new Date()) {
  let last: TroubledUpload | null = null;
  return {
    record: ({ results, durationMs, failed }: FinishedUpload): void => {
      if (failed || durationMs > 3000 + results / 4) {
        const seconds = (durationMs / 1000).toFixed(1);
        last = {
          at: now().toISOString(),
          reason: `an upload of ${String(results)} results ${failed ? "failed after" : "took"} ${seconds} seconds`,
        };
      }
    },
    lastTroubled: (): TroubledUpload | null => last,
  };
}

export type UploadWatch = ReturnType<typeof createUploadWatch>;
