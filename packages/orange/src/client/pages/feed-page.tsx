import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type {
  FeedKind,
  ViewerState,
} from "@shepherdjerred/orange/shared/types.ts";
import { trackOrangeEvent } from "@shepherdjerred/orange/client/lib/analytics.ts";
import {
  openStoryTarget,
  useKeyboardShortcuts,
} from "@shepherdjerred/orange/client/lib/keyboard.ts";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";
import { StoryListItems, useStoryActions } from "./feed-shared.tsx";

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
  const [showFiltered, setShowFiltered] = useState(false);

  useEffect(() => {
    trackOrangeEvent("orange:feed_viewed", {
      feed: props.kind,
      page: props.page,
    });
  }, [props.kind, props.page]);

  const feedQuery = useQuery(
    trpc.feeds.list.queryOptions({ kind: props.kind, page: props.page }),
  );
  const loaded = Loaded.fromQuery(feedQuery);
  const actions = useStoryActions(props.viewer);

  const visibleItems = useMemo(() => {
    const items = feedQuery.data?.items ?? [];
    return items.filter(
      (item) => showFiltered || (!item.hidden && item.filteredReason === null),
    );
  }, [feedQuery.data, showFiltered]);

  const shortcuts = useMemo(() => {
    const openFocusedStory = () => {
      const story = visibleItems[focusIdx];
      if (story === undefined) return;
      openStoryTarget(story, (id) => {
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
  }, [visibleItems, focusIdx, navigate, actions]);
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
        {({ feed }, meta) => {
          const hiddenCount = feed.items.filter(
            (i) => i.hidden || i.filteredReason !== null,
          ).length;
          return (
            <>
              {meta.errors.length > 0 && (
                <div className="hn-banner hn-banner-warn" role="status">
                  Showing cached feed — latest refresh failed.
                </div>
              )}

              <StoryListItems
                items={visibleItems}
                focusIdx={focusIdx}
                viewer={props.viewer}
                actions={actions}
              />

              {hiddenCount > 0 && (
                <div className="hn-filtered-footer">
                  <span>
                    {hiddenCount} {hiddenCount === 1 ? "story" : "stories"}{" "}
                    hidden by mute filters or hide list.
                  </span>
                  <button
                    type="button"
                    className="hn-meta-action"
                    onClick={() => {
                      setShowFiltered((prev) => !prev);
                    }}
                  >
                    {showFiltered ? "Hide filtered" : "Show hidden"}
                  </button>
                </div>
              )}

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
          );
        }}
      </LoadingBlock>
    </div>
  );
}
