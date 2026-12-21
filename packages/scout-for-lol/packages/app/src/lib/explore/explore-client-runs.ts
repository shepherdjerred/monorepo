import type { ExploreActiveRun } from "@scout-for-lol/data";
import {
  applyStreamEvent,
  createPendingTurn,
  type ExplorePendingTurn,
} from "#src/lib/explore/explore-turn-state.ts";
import type { StartExploreTurnInput } from "#src/lib/explore/explore-runs-contract.ts";

export type ExploreClientRun = {
  summary: ExploreActiveRun | null;
  turn: ExplorePendingTurn;
};

/** Map key for a turn that started on `/explore` before the conversation id exists. */
export const NEW_CONVERSATION_KEY = "new";

export function setExploreClientRun(
  current: Map<string, ExploreClientRun>,
  key: string,
  run: ExploreClientRun,
): Map<string, ExploreClientRun> {
  const next = new Map(current);
  next.set(key, run);
  return next;
}

export function removeExploreClientRun(
  current: Map<string, ExploreClientRun>,
  key: string,
): Map<string, ExploreClientRun> {
  const next = new Map(current);
  next.delete(key);
  return next;
}

export function moveExploreClientRun(
  current: Map<string, ExploreClientRun>,
  fromKey: string,
  toKey: string,
  run: ExploreClientRun,
): Map<string, ExploreClientRun> {
  const next = new Map(current);
  next.delete(fromKey);
  next.set(toKey, run);
  return next;
}

/**
 * Place a newly started run under its conversation id without dropping the
 * blank `/explore` alias until that route is on screen.
 *
 * `startTurn` learns the id before `navigate` replaces `/explore`. If the
 * alias is deleted in that window, the empty-state copy remounts for a frame.
 */
export function placeStartedExploreRun(input: {
  current: Map<string, ExploreClientRun>;
  fromKey: string;
  conversationId: string;
  run: ExploreClientRun;
  displayedConversationId: string | null;
}): Map<string, ExploreClientRun> {
  const next = setExploreClientRun(
    input.current,
    input.conversationId,
    input.run,
  );
  if (input.fromKey === input.conversationId) {
    return next;
  }
  return input.displayedConversationId === input.conversationId
    ? removeExploreClientRun(next, input.fromKey)
    : setExploreClientRun(next, input.fromKey, input.run);
}

export function dropNewConversationAlias(input: {
  current: Map<string, ExploreClientRun>;
  displayedConversationId: string | null;
  isExploreRoute: boolean;
}): Map<string, ExploreClientRun> {
  if (!input.isExploreRoute) {
    return removeExploreClientRun(input.current, NEW_CONVERSATION_KEY);
  }
  if (input.displayedConversationId === null) {
    return input.current;
  }
  const alias = input.current.get(NEW_CONVERSATION_KEY);
  if (alias === undefined) {
    return input.current;
  }
  const aliasConversationId =
    alias.summary?.conversationId ?? alias.turn.conversationId;
  return aliasConversationId === input.displayedConversationId
    ? removeExploreClientRun(input.current, NEW_CONVERSATION_KEY)
    : input.current;
}

export function clearExploreClientError(
  current: Map<string, string>,
  conversationId: string,
): Map<string, string> {
  if (!current.has(conversationId)) return current;
  const next = new Map(current);
  next.delete(conversationId);
  return next;
}

export function shouldReconcileMissingExploreRun(input: {
  runId: string;
  discoveredRunIds: ReadonlySet<string>;
  observedRunIds: ReadonlySet<string>;
}): boolean {
  return (
    !input.discoveredRunIds.has(input.runId) &&
    !input.observedRunIds.has(input.runId)
  );
}

export function detectBrowserTimezone(): string | undefined {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone.trim();
    return tz.length > 0 && tz.length <= 100 ? tz : undefined;
  } catch {
    return undefined;
  }
}

export function buildExploreStartMutationInput(input: StartExploreTurnInput) {
  const browserTimezone = detectBrowserTimezone();
  return {
    ...(input.model === undefined ? {} : { model: input.model }),
    conversationId: input.conversationId,
    question: input.question,
    attach: input.attach,
    ...(input.attachmentIds === undefined || input.attachmentIds.length === 0
      ? {}
      : { attachmentIds: [...input.attachmentIds] }),
    ...(browserTimezone === undefined ? {} : { browserTimezone }),
  };
}

export function seedDiscoveredExploreRun(
  summary: ExploreActiveRun,
): ExploreClientRun {
  const seeded = applyStreamEvent(
    createPendingTurn({
      conversationId: summary.conversationId,
      question: null,
      leafIdAtStart: summary.leafIdAtStart,
    }),
    {
      type: "started",
      runId: summary.runId,
      conversationId: summary.conversationId,
      questionMessageId: summary.questionMessageId,
    },
  );
  return { summary, turn: seeded };
}
