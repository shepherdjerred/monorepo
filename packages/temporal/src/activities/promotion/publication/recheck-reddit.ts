import {
  assertPromotionOwnership,
  updatePromotionState,
  type PromotionStore,
} from "#activities/promotion/store.ts";
import { promotionRequiredEnv } from "#activities/promotion/transport.ts";
import type {
  PromotionState,
  PromotionTarget,
} from "#shared/promotion/model.ts";
import { savePromotionEvidence } from "./evidence.ts";
import { promotionObservationText } from "./observation.ts";
import {
  capturePublicRedditReceipt,
  publicRedditRemoval,
} from "./public-receipt.ts";

/** Recheck the last exact receipt before replacing a public standalone post. */
export async function assertPreviousRedditPostVisible(input: {
  target: PromotionTarget;
  state: PromotionState;
  store: PromotionStore;
  occurrenceId: string;
  signal: AbortSignal;
}) {
  const { target, state, store, occurrenceId, signal } = input;
  if (target.account !== "reddit" || target.action !== "repost") return;
  const prior = state.attempts.findLast(
    (attempt) => !["no-action", "unconfirmed"].includes(attempt.status),
  );
  if (prior?.status !== "verified" || prior.receiptUrl === null) return;
  const expectedQuote = prior.contentExcerpt?.split("\n")[0]?.trim();
  if (expectedQuote === undefined || expectedQuote === "") return;
  const page = await capturePublicRedditReceipt({
    target,
    url: prior.receiptUrl,
    baseUrl: promotionRequiredEnv("PINCHTAB_BASE_URL"),
    token: promotionRequiredEnv("PINCHTAB_TOKEN"),
    signal,
    saveEvidence: (bytes) =>
      savePromotionEvidence(target.id, occurrenceId, bytes, false),
    expectedQuote,
  });
  if (!publicRedditRemoval(promotionObservationText(page.text))) return;
  await updatePromotionState(store, target.id, (current) => {
    assertPromotionOwnership(current, occurrenceId);
    return {
      ...current,
      attempts: current.attempts.map((attempt) =>
        attempt.occurrenceId === prior.occurrenceId &&
        attempt.status === "verified"
          ? {
              ...attempt,
              status: "filtered",
              moderation: {
                observedAt: new Date().toISOString(),
                evidenceKey: page.screenshotKey,
              },
            }
          : attempt,
      ),
    };
  });
  throw new Error(
    "Previous Reddit post was later filtered; review the removal before resuming",
  );
}
