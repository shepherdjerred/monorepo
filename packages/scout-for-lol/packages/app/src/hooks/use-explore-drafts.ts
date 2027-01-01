import { useCallback } from "react";
import { useLocation, useNavigate } from "react-router";
import {
  readExploreDraft,
  takenExploreDraft,
} from "#src/lib/explore/explore-draft-link.ts";

/** Words another page sent, and how to say they are in the box. */
export type ArrivingDraft = {
  readonly text: string | null;
  readonly onTaken: () => Promise<void>;
};

/**
 * What another page asked to have typed into a new chat.
 *
 * It stays in the history entry until the question is sent, so reloading the
 * page types it again. Once the ask box has it the entry is replaced by one
 * marked as taken, so coming Back to it does not.
 */
export function useArrivingExploreDraft(
  conversationId: string | null,
): ArrivingDraft {
  const location = useLocation();
  const navigate = useNavigate();
  const text =
    conversationId === null ? readExploreDraft(location.state) : null;
  const onTaken = useCallback(async (): Promise<void> => {
    if (text === null) return;
    await navigate("/explore", {
      replace: true,
      state: takenExploreDraft(text),
    });
  }, [navigate, text]);
  return { text, onTaken };
}
