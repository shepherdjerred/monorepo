import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import {
  DEFAULT_ACCOUNT_PREFERENCES,
  type FeedKind,
  type StoryItem,
  type ViewerState,
} from "@shepherdjerred/orange/shared/types.ts";
import {
  openStoryTarget,
  useKeyboardShortcuts,
} from "@shepherdjerred/orange/client/lib/keyboard.ts";
import {
  useFilteredStories,
  useFilters,
} from "@shepherdjerred/orange/client/lib/use-filters.ts";
import { FilterStrip } from "@shepherdjerred/orange/client/components/filter-strip.tsx";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";
import { StoryListItems, useStoryActions } from "./feed-shared.tsx";

const NO_STORIES: readonly StoryItem[] = [];

const ROUTE_MAP: Record<
  FeedKind,
  "/top" | "/new" | "/best" | "/ask" | "/show" | "/jobs"
> = {
  top: "/top",
  new: "/new",
  best: "/best",
  ask: "/ask",
  show: "/show",
  jobs: "/jobs",
};

const HEADING_MAP: Record<FeedKind, string> = {
  top: "Orange — Top Stories",
  new: "Orange — Newest Stories",
  best: "Orange — Best Stories",
  ask: "Orange — Ask HN",
  show: "Orange — Show HN",
  jobs: "Orange — Jobs",
};

export function FeedPage(props: {
  readonly kind: FeedKind;
  readonly page: number;
  readonly viewer: ViewerState | undefined;
}) {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const [focusIdx, setFocusIdx] = useState(-1);

  const feedQuery = useQuery(
    trpc.feeds.list.queryOptions({ kind: props.kind, page: props.page }),
  );
  const loaded = Loaded.fromQuery(feedQuery);
  const actions = useStoryActions(props.viewer);

  const filters = useFilters(props.viewer);
  const stories = useFilteredStories(
    feedQuery.data?.items ?? NO_STORIES,
    filters.active,
  );
  const visibleItems = stories.visible;
  const { xMirrorPreference } =
    props.viewer?.account?.preferences ?? DEFAULT_ACCOUNT_PREFERENCES;

  const shortcuts = useMemo(() => {
    const openFocusedStory = () => {
      const story = visibleItems[focusIdx];
      if (story === undefined) return;
      openStoryTarget(story, xMirrorPreference, (id) => {
        void navigate({ to: "/item/$id", params: { id } });
      });
    };

    return {
      j: () => {
        setFocusIdx((i) =>
          visibleItems.length === 0
            ? -1
            : Math.min(visibleItems.length - 1, i + 1),
        );
      },
      k: () => {
        setFocusIdx((i) => Math.max(0, i - 1));
      },
      o: openFocusedStory,
      Enter: openFocusedStory,
      c: () => {
        const story = visibleItems[focusIdx];
        if (story === undefined) return;
        void navigate({ to: "/item/$id", params: { id: String(story.id) } });
      },
      v: () => {
        const story = visibleItems[focusIdx];
        if (story !== undefined) actions.onVote(story);
      },
      s: () => {
        const story = visibleItems[focusIdx];
        if (story !== undefined) actions.onToggleBookmark(story);
      },
      h: () => {
        const story = visibleItems[focusIdx];
        if (story !== undefined) actions.onToggleHide(story);
      },
    };
  }, [visibleItems, focusIdx, navigate, actions, xMirrorPreference]);
  useKeyboardShortcuts(shortcuts);

  const routePath = ROUTE_MAP[props.kind];

  return (
    <div>
      <h1 className="sr-only">{HEADING_MAP[props.kind]}</h1>
      {actions.actionError !== null && (
        <div className="hn-banner hn-banner-error" role="alert">
          <span>{actions.actionError}</span>
          <button type="button" className="hn-btn" onClick={actions.clearError}>
            Dismiss
          </button>
        </div>
      )}

      <LoadingBlock values={{ feed: loaded }}>
        {({ feed }, meta) => (
          <>
            {meta.errors.length > 0 && (
              <div className="hn-banner hn-banner-warn" role="status">
                Showing cached feed — latest refresh failed.
              </div>
            )}

            <FilterStrip filters={filters.active} stories={stories} />
            <StoryListItems
              items={visibleItems}
              filters={filters.active}
              focusIdx={focusIdx}
              viewer={props.viewer}
              actions={actions}
            />

            <div className="hn-pagination">
              {feed.page > 1 && (
                <Link to={routePath} search={{ page: feed.page - 1 }}>
                  ← Prev
                </Link>
              )}
              {feed.hasMore && (
                <Link to={routePath} search={{ page: feed.page + 1 }}>
                  More →
                </Link>
              )}
            </div>
          </>
        )}
      </LoadingBlock>
    </div>
  );
}
