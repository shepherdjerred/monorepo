import type { FileContext } from "#automation/files/types.ts";
import type { PublicationIOIntentRef } from "#shared/publication-proof/io.ts";
import type { PublicationEffect } from "#shared/publication-proof/effects.ts";
import { FileOperationConflict } from "#filesystem/operations-types.ts";
import { PublicationEffectState } from "./effect-state.ts";
import { publicationForwardSteps } from "./steps.ts";
import { publicationInverse, type InverseAction } from "./inverse.ts";

export type PublicationInverseReplay = {
  continuationId: string | null;
  prepareBaseline?: (state: PublicationEffectState) => void;
};

/** Replays only actual durable events. It never upgrades these JSON values into a ContentProof. */
export function replayPublication(
  context: FileContext,
  intent: PublicationIOIntentRef,
  records: readonly PublicationEffect[],
  inverse?: PublicationInverseReplay,
) {
  const state = new PublicationEffectState(
    intent,
    publicationForwardSteps(context, intent.intent),
  );
  let actions: InverseAction[] = [];
  let inverseNamespace: string | null | undefined;
  for (const record of records) {
    const next = state.next;
    const startsInverse = record.effect.operationId.startsWith("recover-");
    if (
      startsInverse &&
      (inverseNamespace === undefined ||
        inverseNamespace !== record.continuationId)
    ) {
      if (inverse === undefined)
        throw new FileOperationConflict(
          "Compensated publication cannot resume forward effects",
        );
      if (inverseNamespace === undefined) inverse.prepareBaseline?.(state);
      actions = publicationInverse(context, state, record.continuationId);
      state.replaceRemaining(actions.flatMap((action) => action.events));
      inverseNamespace = record.continuationId;
    } else if (
      next?.continuationId !== undefined &&
      next.continuationId !== record.continuationId
    ) {
      throw new FileOperationConflict(
        "Publication inverse namespace changed unexpectedly",
      );
    }
    state.accept(record);
  }
  // Re-derive only work remaining after the complete durable prefix. In
  // particular a complete inverse journal awaiting its PG commit is no new IO.
  if (inverse !== undefined) {
    if (inverseNamespace === undefined) inverse.prepareBaseline?.(state);
    actions = publicationInverse(context, state, inverse.continuationId);
    state.replaceRemaining(actions.flatMap((action) => action.events));
  }
  return { state, actions };
}
