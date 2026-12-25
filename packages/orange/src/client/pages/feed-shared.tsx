import { DEFAULT_ACCOUNT_PREFERENCES } from "@shepherdjerred/orange/shared/choices.ts";
import type {
  StoryItem,
  ViewerState,
} from "@shepherdjerred/orange/shared/types.ts";
import {
  evaluateStoryFilters,
  type ActiveFilter,
} from "@shepherdjerred/orange/client/lib/filters.ts";
import { StoryRow } from "@shepherdjerred/orange/client/components/story-row.tsx";
import type { StoryActions } from "./feed-actions.ts";

export function StoryActionError(props: { readonly actions: StoryActions }) {
  const { actionError, clearError } = props.actions;
  if (actionError === null) return null;
  return (
    <div className="hn-banner hn-banner-error" role="alert">
      <span>{actionError}</span>
      <button type="button" className="hn-btn" onClick={clearError}>
        Dismiss
      </button>
    </div>
  );
}

export function StoryListItems(props: {
  readonly items: readonly StoryItem[];
  readonly focusedId: number | null;
  readonly viewer: ViewerState | undefined;
  readonly filters: readonly ActiveFilter[];
  readonly actions: StoryActions;
}) {
  const prefs =
    props.viewer?.account?.preferences ?? DEFAULT_ACCOUNT_PREFERENCES;
  return (
    <ol className="hn-story-list">
      {props.items.map((story) => (
        <StoryRow
          key={story.id}
          story={story}
          focused={story.id === props.focusedId}
          authenticated={props.viewer?.authenticated === true}
          writesEnabled={props.viewer?.flags.writesEnabled === true}
          linkPrefs={prefs}
          filterResult={evaluateStoryFilters(
            story.categoryScores,
            props.filters,
          )}
          openExternalInNewTab={prefs.openExternalInNewTab}
          onVote={props.actions.onVote}
          onToggleBookmark={props.actions.onToggleBookmark}
          onToggleHide={props.actions.onToggleHide}
        />
      ))}
    </ol>
  );
}
