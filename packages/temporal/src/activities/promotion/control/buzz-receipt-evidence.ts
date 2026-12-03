import type { BuzzReceiptEvidence } from "@shepherdjerred/ops-model/promotion/buzz-receipt-evidence.ts";
import type { PromotionAttempt } from "#shared/promotion/model.ts";
import type { BuzzActivityWindow } from "./buzz-activity-window.ts";

export function validateBuzzReceiptEvidence(input: {
  evidence: BuzzReceiptEvidence;
  attempt: Pick<
    PromotionAttempt,
    "occurrenceId" | "attemptedAt" | "contentHash"
  >;
  activityWindow: BuzzActivityWindow;
  now: number;
}): void {
  const { evidence, attempt, activityWindow, now } = input;
  if (
    evidence.originalOccurrenceId !== attempt.occurrenceId ||
    evidence.attemptedAt !== attempt.attemptedAt ||
    evidence.contentHash !== attempt.contentHash
  ) {
    throw new Error("Buzz receipt evidence original attempt mismatch");
  }

  const startedAt = Date.parse(activityWindow.startedAt);
  const attemptedAt = Date.parse(attempt.attemptedAt);
  const lastActionAt = Date.parse(evidence.observation.lastActionAt);
  const completedAt = Date.parse(activityWindow.completedAt);
  const workflowClosedAt = Date.parse(activityWindow.workflowClosedAt);
  const observedAt = Date.parse(evidence.observation.observedAt);

  if (!(
    startedAt <= attemptedAt &&
    attemptedAt < lastActionAt &&
    lastActionAt < completedAt &&
    completedAt <= workflowClosedAt
  )) {
    throw new Error(
      "Buzz bump watermark is outside the original effect window",
    );
  }
  if (!(workflowClosedAt <= observedAt && observedAt <= now)) {
    throw new Error("Buzz receipt observation is outside the review window");
  }
}
