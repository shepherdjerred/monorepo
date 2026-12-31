import { canTryAgain } from "#src/lib/query/retry-read.ts";

/** A failed action, as the page tells its reader. */
export type PageFailure = { readonly text: string; readonly canRetry: boolean };

export function pageFailure(error: unknown): PageFailure {
  return {
    text: error instanceof Error ? error.message : String(error),
    canRetry: canTryAgain(error),
  };
}
