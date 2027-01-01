import type { NavigateFunction } from "react-router";
import {
  EXPLORE_QUESTION_MAX_LENGTH,
  ExploreQuestionSchema,
} from "@scout-for-lol/data";
import { z } from "zod";

/**
 * Opening Explore with words already in the ask box, from another page.
 *
 * The words travel in the navigation state, not the URL, so they are never in
 * a link, a log or an analytics event. Both ends are here so the shape of that
 * state is nobody else's business.
 */
const DraftStateSchema = z.object({
  exploreDraft: ExploreQuestionSchema,
  /** The page load whose ask box has already been given the words. */
  exploreDraftTakenBy: z.string().optional(),
});

/** Different after every reload, which is when the ask box is empty again. */
const PAGE_LOAD = crypto.randomUUID();

/** Open a new Explore chat with `text` typed in and unsent. */
export function openExploreWithDraft(
  navigate: NavigateFunction,
  text: string,
): ReturnType<NavigateFunction> {
  const state: z.input<typeof DraftStateSchema> = {
    exploreDraft: text.trim().slice(0, EXPLORE_QUESTION_MAX_LENGTH),
  };
  return navigate("/explore", { state });
}

/**
 * The words another page sent that this page load has not typed in yet, or
 * null for any other navigation state.
 */
export function readExploreDraft(state: unknown): string | null {
  const draft = DraftStateSchema.safeParse(state).data;
  return draft === undefined || draft.exploreDraftTakenBy === PAGE_LOAD
    ? null
    : draft.exploreDraft;
}

/** The state of a history entry whose words are now in the ask box. */
export function takenExploreDraft(
  text: string,
): z.input<typeof DraftStateSchema> {
  return { exploreDraft: text, exploreDraftTakenBy: PAGE_LOAD };
}

/** Words arriving in a box that already has some go under them. */
export function addExploreDraft(current: string, arriving: string): string {
  return current.trim().length === 0 ? arriving : `${current}\n\n${arriving}`;
}
