import { useCallback, useState } from "react";
import { useLocation } from "react-router";
import type { ExploreMessage } from "@scout-for-lol/data";
import type { ExploreRunsContextValue } from "#src/lib/explore/explore-runs-contract.ts";
import { track } from "#src/lib/analytics.ts";
import { shouldOpenStartedExploreConversation } from "#src/lib/explore/explore-navigation.ts";

/**
 * The four ways a turn starts — ask/follow-up, edit, regenerate, retry — all
 * funnel into `runs.startTurn`. This hook owns that funnel (and its analytics
 * `kind` labelling) so the route component stays about layout and wiring.
 */
export function useExploreTurnActions(params: {
  conversationId: string | null;
  model?: "gpt-6-luna" | "gpt-6.1-sol" | undefined;
  messages: ExploreMessage[];
  runs: ExploreRunsContextValue;
  setRestoredDraft: (draft: string | null) => void;
}): {
  /** The chat a question started here, to show in place of the blank page. */
  startedConversationId: string | null;
  /** Resolves true once the turn has started, false when it was refused. */
  ask: (text: string, attachmentIds?: readonly string[]) => Promise<boolean>;
  handleEdit: (message: ExploreMessage, edited: string) => void;
  handleRegenerate: (message: ExploreMessage) => void;
  handleRetry: (question: ExploreMessage) => void;
} {
  const { conversationId, model, messages, runs, setRestoredDraft } = params;
  const locationKey = useLocation().key;
  const [opened, setOpened] = useState<{
    submittedConversationId: string | null;
    submittedLocationKey: string;
    conversationId: string;
  } | null>(null);

  const ask = useCallback(
    async (
      text: string,
      attachmentIds: readonly string[] = [],
    ): Promise<boolean> => {
      setRestoredDraft(null);
      const started = await runs.startTurn({
        ...(model === undefined ? {} : { model }),
        conversationId,
        question: text,
        attach: { kind: "leaf" },
        attachmentIds,
        displayQuestion: text,
        leafIdAtStart: messages.at(-1)?.id ?? null,
      });
      if (started === null) {
        setRestoredDraft(text);
        return false;
      }
      track("explore_turn_started", {
        kind: conversationId === null ? "new" : "follow_up",
      });
      setOpened({
        submittedConversationId: conversationId,
        submittedLocationKey: locationKey,
        conversationId: started.conversationId,
      });
      return true;
    },
    [conversationId, model, locationKey, messages, runs, setRestoredDraft],
  );

  const handleEdit = useCallback(
    (message: ExploreMessage, edited: string) => {
      // Editing forks the question: a sibling under the same parent, or a
      // new root when the edited question *is* the root — the fork a parent
      // id cannot name, which is why `attach` exists.
      void (async () => {
        const started = await runs.startTurn({
          ...(model === undefined ? {} : { model }),
          conversationId,
          question: edited,
          attach:
            message.parentId === null
              ? { kind: "root" }
              : { kind: "message", messageId: message.parentId },
          displayQuestion: edited,
          leafIdAtStart: messages.at(-1)?.id ?? null,
        });
        if (started !== null) track("explore_turn_started", { kind: "edit" });
      })();
    },
    [conversationId, model, messages, runs],
  );

  const handleRegenerate = useCallback(
    (message: ExploreMessage) => {
      // The parent of an answer is the question it belongs to.
      if (message.parentId === null) {
        return;
      }
      const parentId = message.parentId;
      void (async () => {
        const started = await runs.startTurn({
          ...(model === undefined ? {} : { model }),
          conversationId,
          question: null,
          attach: { kind: "message", messageId: parentId },
          displayQuestion: null,
          leafIdAtStart: messages.at(-1)?.id ?? null,
        });
        if (started !== null) {
          track("explore_turn_started", { kind: "regenerate" });
        }
      })();
    },
    [conversationId, model, messages, runs],
  );

  // Answer a question whose turn was interrupted. Attaches to the question
  // itself rather than to a parent, because there is no answer to fork from —
  // that is the whole reason it is stranded.
  const handleRetry = useCallback(
    (question: ExploreMessage) => {
      void (async () => {
        const started = await runs.startTurn({
          ...(model === undefined ? {} : { model }),
          conversationId,
          question: null,
          attach: { kind: "message", messageId: question.id },
          displayQuestion: null,
          leafIdAtStart: messages.at(-1)?.id ?? null,
        });
        if (started !== null) track("explore_turn_started", { kind: "retry" });
      })();
    },
    [conversationId, model, messages, runs],
  );

  const startedConversationId =
    opened !== null &&
    shouldOpenStartedExploreConversation({
      ...opened,
      currentLocationKey: locationKey,
    })
      ? opened.conversationId
      : null;

  return {
    startedConversationId,
    ask,
    handleEdit,
    handleRegenerate,
    handleRetry,
  };
}
