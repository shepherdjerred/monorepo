import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type {
  FeedKind,
  StoryItem,
  ViewerState,
} from "@shepherdjerred/orange/shared/types.ts";
import {
  useFilteredStories,
  useFilters,
} from "@shepherdjerred/orange/client/lib/use-filters.ts";
import { FilterStrip } from "@shepherdjerred/orange/client/components/filter-strip.tsx";
import { PageTitle } from "@shepherdjerred/orange/client/lib/page-title.tsx";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";
import { useStoryActions, useStoryShortcuts } from "./feed-actions.ts";
import { StoryActionError, StoryListItems } from "./feed-shared.tsx";

const NO_STORIES: readonly StoryItem[] = [];

const FEEDS = {
  top: { path: "/top", title: "Top stories" },
  new: { path: "/new", title: "New" },
  best: { path: "/best", title: "Best" },
  ask: { path: "/ask", title: "Ask HN" },
  show: { path: "/show", title: "Show HN" },
  jobs: { path: "/jobs", title: "Jobs" },
} as const satisfies Record<FeedKind, unknown>;

export function FeedPage(props: {
  readonly kind: FeedKind;
  readonly page: number;
  readonly viewer: ViewerState | undefined;
}) {
  const trpc = useTRPC();
  const { path, title } = FEEDS[props.kind];
  const feedQuery = useQuery(
    trpc.feeds.list.queryOptions({ kind: props.kind, page: props.page }),
  );
  const actions = useStoryActions(props.viewer);
  const filters = useFilters(props.viewer);
  const stories = useFilteredStories(
    feedQuery.data?.items ?? NO_STORIES,
    filters.active,
  );
  const focusedId = useStoryShortcuts(stories.visible, actions, props.viewer);

  return (
    <div>
      <PageTitle name={title} />
      <h1 className="sr-only">{title}</h1>
      <StoryActionError actions={actions} />

      <LoadingBlock values={{ feed: Loaded.fromQuery(feedQuery) }}>
        {({ feed }, meta) => (
          <>
            {meta.errors.length > 0 && (
              <div className="hn-banner hn-banner-warn" role="status">
                Couldn&apos;t refresh. Showing the last stories loaded.
              </div>
            )}

            <FilterStrip filters={filters.active} stories={stories} />
            <StoryListItems
              items={stories.visible}
              filters={filters.active}
              focusedId={focusedId}
              viewer={props.viewer}
              actions={actions}
            />

            {(feed.page > 1 || feed.hasMore) && (
              <div className="hn-pagination">
                {feed.page > 1 && (
                  <Link to={path} rel="prev" search={{ page: feed.page - 1 }}>
                    Previous
                  </Link>
                )}
                {feed.hasMore && (
                  <Link to={path} rel="next" search={{ page: feed.page + 1 }}>
                    More
                  </Link>
                )}
              </div>
            )}
          </>
        )}
      </LoadingBlock>
    </div>
  );
}
