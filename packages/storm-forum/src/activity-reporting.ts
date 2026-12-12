import { ApplicationFailure } from "@temporalio/activity";

/** Keep Temporal's failure semantics while reporting unexpected activity failures. */
export async function reportForumActivity<T>(
  action: () => Promise<T>,
  report: (error: unknown) => void,
): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (!(error instanceof ApplicationFailure && error.nonRetryable === true)) {
      report(error);
    }
    throw error;
  }
}
