import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  DEFAULT_ACCOUNT_PREFERENCES,
  hnItemUrl,
  type StoryItem,
  type ViewerState,
} from "@shepherdjerred/orange/shared/types.ts";
import {
  evaluateStoryFilters,
  type ActiveFilter,
} from "@shepherdjerred/orange/client/lib/filters.ts";
import { StoryRow } from "@shepherdjerred/orange/client/components/story-row.tsx";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";

async function shareStoryUrl(story: StoryItem): Promise<void> {
  const shareUrl = `${globalThis.location.origin}/item/${String(story.id)}`;
  try {
    if (typeof navigator.share === "function") {
      await navigator.share({ title: story.title, url: shareUrl });
      return;
    }
    await navigator.clipboard.writeText(shareUrl);
  } catch {
    // Share sheet dismissed or clipboard write blocked
  }
}

function shareStory(story: StoryItem): void {
  void shareStoryUrl(story);
}

export function useStoryActions(viewer: ViewerState | undefined) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [actionError, setActionError] = useState<string | null>(null);

  const mutationCallbacks = {
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: trpc.feeds.pathKey() });
      void queryClient.invalidateQueries({ queryKey: trpc.library.pathKey() });
      void queryClient.invalidateQueries({ queryKey: trpc.items.pathKey() });
    },
    onError: (err: { readonly message: string }) => {
      setActionError(err.message);
    },
  };

  const voteMutation = useMutation(
    trpc.hnActions.vote.mutationOptions(mutationCallbacks),
  );
  const bookmarkMutation = useMutation(
    trpc.library.toggleBookmark.mutationOptions(mutationCallbacks),
  );
  const hideMutation = useMutation(
    trpc.library.toggleLocalHide.mutationOptions(mutationCallbacks),
  );

  const authenticated = viewer?.authenticated === true;
  const writesEnabled = viewer?.flags.writesEnabled === true;

  const onVote = (story: StoryItem) => {
    if (!authenticated) {
      void navigate({ to: "/login" });
      return;
    }
    if (!writesEnabled) {
      window.open(hnItemUrl(story.id), "_blank", "noopener,noreferrer");
      return;
    }
    voteMutation.mutate({
      itemId: story.id,
      direction: story.upvoted ? "un" : "up",
    });
  };

  const onToggleBookmark = (story: StoryItem) => {
    if (!authenticated) {
      void navigate({ to: "/login" });
      return;
    }
    bookmarkMutation.mutate({
      itemId: story.id,
      saved: !story.bookmarked,
      titleSnapshot: story.title,
      urlSnapshot: story.url,
      authorSnapshot: story.by,
    });
  };

  const onToggleHide = (story: StoryItem) => {
    if (!authenticated) {
      void navigate({ to: "/login" });
      return;
    }
    hideMutation.mutate({
      itemId: story.id,
      hidden: !story.hidden,
    });
  };

  return {
    actionError,
    clearError: () => {
      setActionError(null);
    },
    onVote,
    onToggleBookmark,
    onToggleHide,
    onShare: shareStory,
  };
}

export function StoryListItems(props: {
  readonly items: readonly StoryItem[];
  readonly focusIdx: number;
  readonly viewer: ViewerState | undefined;
  readonly filters: readonly ActiveFilter[];
  readonly actions: ReturnType<typeof useStoryActions>;
}) {
  const prefs =
    props.viewer?.account?.preferences ?? DEFAULT_ACCOUNT_PREFERENCES;
  return (
    <ol className="hn-story-list">
      {props.items.map((story, idx) => (
        <StoryRow
          key={story.id}
          story={story}
          focused={idx === props.focusIdx}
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
          onShare={props.actions.onShare}
        />
      ))}
    </ol>
  );
}
