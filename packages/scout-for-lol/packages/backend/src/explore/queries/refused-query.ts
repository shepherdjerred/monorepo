import { ScopeRefusedError } from "#src/reports/duckdb/plan-source.ts";
import { ScanBudgetExceededError } from "#src/reports/duckdb/plan-budget.ts";
import { ReportLakeRebuildingError } from "#src/report-lake/recovery/lake-recovery.ts";

/** A failure the model can act on or explain; anything else is rethrown. */
export function refusedQuery(error: unknown): { refused: string } {
  // A scope the model chose that the source cannot serve is its mistake to
  // correct, not a failure: say how. A bare error made it retry the same call
  // until the turn gave up.
  if (error instanceof ScopeRefusedError) {
    return {
      refused:
        error.servedBy === "global"
          ? `${error.message} Run it again with servers null.`
          : `${error.message} If the question is about the user's own people, run it again with their servers, or with "my_accounts" if that is what servers accepts. Otherwise tell the user this.`,
    };
  }
  // Too wide a global scan: the fix is a narrower window, not a retry.
  if (error instanceof ScanBudgetExceededError) {
    return { refused: error.message };
  }
  if (error instanceof ReportLakeRebuildingError) {
    return {
      refused: `${error.message} Tell the user this instead of retrying.`,
    };
  }
  throw error;
}

/** {@link refusedQuery} for a tool that answers a mistake by throwing. */
export function throwRefusal(error: unknown): never {
  throw new Error(refusedQuery(error).refused, { cause: error });
}
