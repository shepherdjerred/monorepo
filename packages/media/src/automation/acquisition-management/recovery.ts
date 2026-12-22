import type { MediaAutomationContext } from "#automation/context.ts";
import { submit } from "#automation/acquisition-submission.ts";
import { acquisitionInvocation } from "./invocation.ts";

/** Observe only a journaled uncertain add. All attempts in a sweep retain its original SDK and allowance. */
export async function reconcileUnconfirmedSubmission(
  context: MediaAutomationContext,
  attemptId: string,
): Promise<void> {
  context.plexBindingExecution().signal.throwIfAborted();
  const attempt = await context.db.acquisitionAttempt.findUniqueOrThrow({
    where: { id: attemptId },
  });
  if (
    attempt.torrentId !== null ||
    !["submitting", "submission_unknown"].includes(attempt.state)
  )
    return;
  const input = {
    operationId: attempt.coordinatorOperationId ?? attempt.operationId,
    attemptId,
  };
  const result = await submit(
    await acquisitionInvocation(context, { attemptId }),
    input,
  );
  if (result.status === "blocked")
    await context.db.operation.update({
      where: { id: input.operationId },
      data: { status: "reconciling" },
    });
}
