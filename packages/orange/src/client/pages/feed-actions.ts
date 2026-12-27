import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { DEFAULT_ACCOUNT_PREFERENCES } from "@shepherdjerred/orange/shared/choices.ts";
import { hnItemUrl } from "@shepherdjerred/orange/shared/links.ts";
import type {
  StoryItem,
  ViewerState,
} from "@shepherdjerred/orange/shared/types.ts";
import {
  openStoryTarget,
  useKeyboardShortcuts,
} from "@shepherdjerred/orange/client/lib/keyboard.ts";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";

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

  return {
    actionError,
    clearError: () => {
      setActionError(null);
    },
    onVote: (story: StoryItem) => {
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
    },
    onToggleBookmark: (story: StoryItem) => {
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
    },
    onToggleHide: (story: StoryItem) => {
      if (!authenticated) {
        void navigate({ to: "/login" });
        return;
      }
      hideMutation.mutate({ itemId: story.id, hidden: !story.hidden });
    },
  };
}

export type StoryActions = ReturnType<typeof useStoryActions>;

/** Keyboard control of a story list. Returns the focused story's ID. */
export function useStoryShortcuts(
  stories: readonly StoryItem[],
  actions: StoryActions,
  viewer: ViewerState | undefined,
): number | null {
  const navigate = useNavigate();
  const [focusIdx, setFocusIdx] = useState(-1);
  const clampedIdx = focusIdx >= stories.length ? stories.length - 1 : focusIdx;
  const focused = stories[clampedIdx];
  const focusedId = focused?.id ?? null;
  const { xMirrorPreference, openExternalInNewTab } =
    viewer?.account?.preferences ?? DEFAULT_ACCOUNT_PREFERENCES;

  const shortcuts = useMemo(() => {
    const withFocused = (run: (story: StoryItem) => void) => () => {
      if (focused !== undefined) run(focused);
    };
    const openItem = (id: string) => {
      void navigate({ to: "/item/$id", params: { id } });
    };
    const openStory = withFocused((story) => {
      openStoryTarget(story, xMirrorPreference, openItem, openExternalInNewTab);
    });
    const moveTo = (index: number) => {
      const story = stories[index];
      if (story === undefined) return;
      setFocusIdx(index);
      document
        .querySelector(`[data-story-id="${String(story.id)}"]`)
        ?.scrollIntoView({ block: "nearest" });
    };
    return {
      j: () => {
        moveTo(Math.min(stories.length - 1, clampedIdx + 1));
      },
      k: () => {
        moveTo(Math.max(0, clampedIdx - 1));
      },
      o: openStory,
      Enter: openStory,
      c: withFocused((story) => {
        openItem(String(story.id));
      }),
      v: withFocused(actions.onVote),
      s: withFocused(actions.onToggleBookmark),
      h: withFocused(actions.onToggleHide),
    };
  }, [
    stories,
    clampedIdx,
    focused,
    navigate,
    actions,
    xMirrorPreference,
    openExternalInNewTab,
  ]);
  useKeyboardShortcuts(shortcuts);

  return focusedId;
}
