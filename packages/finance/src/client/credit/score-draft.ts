/** Credit scores as they are typed, before they are saved. */

import {
  type Bureau,
  SCORE_MODELS,
} from "@shepherdjerred/finance/engine/credit-scores.ts";
import type {
  CreditScores,
  NewScore,
} from "@shepherdjerred/finance/server/credit/scores.ts";

export type ScoreDraft = {
  readonly bureau: Bureau;
  readonly score: string;
  readonly model: string;
  /** The model is typed in, not picked from the list. */
  readonly isOtherModel: boolean;
  readonly source: string;
};

export function draftOf(
  bureau: Bureau,
  last: Pick<NewScore, "model" | "source"> | null,
  score = "",
): ScoreDraft {
  const model = last?.model ?? SCORE_MODELS[0];
  return {
    bureau,
    score,
    model,
    isOtherModel: !SCORE_MODELS.some((known) => known === model),
    source: last?.source ?? "",
  };
}

/** An empty score for every bureau, set up the way it was the last time. */
export function newDrafts({ bureaus }: CreditScores): readonly ScoreDraft[] {
  return bureaus.map(({ bureau, latest }) => draftOf(bureau, latest));
}

export function toScore(draft: ScoreDraft, asOf: string): NewScore {
  const source = draft.source.trim();
  return {
    bureau: draft.bureau,
    model: draft.model.trim(),
    score: Number(draft.score),
    asOf,
    source: source === "" ? null : source,
  };
}

/** The bureaus with a score written in. The others are left alone. */
export function filledIn(drafts: readonly ScoreDraft[]): readonly ScoreDraft[] {
  return drafts.filter((draft) => draft.score.trim() !== "");
}
