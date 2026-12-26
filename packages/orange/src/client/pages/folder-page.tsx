import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type {
  StoryItem,
  ViewerState,
} from "@shepherdjerred/orange/shared/types.ts";
import { FilterStrip } from "@shepherdjerred/orange/client/components/filter-strip.tsx";
import { PageTitle } from "@shepherdjerred/orange/client/lib/page-title.tsx";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";
import {
  useFilteredStories,
  useFilters,
} from "@shepherdjerred/orange/client/lib/use-filters.ts";
import { useStoryActions, useStoryShortcuts } from "./feed-actions.ts";
import { StoryActionError, StoryListItems } from "./feed-shared.tsx";
import { describeFolder } from "./filters-folders-section.tsx";

const NO_STORIES: readonly StoryItem[] = [];

function FolderFeed(props: {
  readonly slug: string;
  readonly viewer: ViewerState;
}) {
  const trpc = useTRPC();
  const query = useQuery(
    trpc.categories.folderFeed.queryOptions({ slug: props.slug }),
  );
  const actions = useStoryActions(props.viewer);
  const filters = useFilters(props.viewer);
  // The folder already says what belongs in it, so a topic hidden from the
  // front page can still have a folder of its own.
  const tagFilters = useMemo(
    () => filters.active.filter((filter) => filter.action === "TAG"),
    [filters.active],
  );
  const stories = useFilteredStories(
    query.data?.items ?? NO_STORIES,
    tagFilters,
  );
  const focusedId = useStoryShortcuts(stories.visible, actions, props.viewer);

  return (
    <LoadingBlock values={{ feed: Loaded.fromQuery(query) }}>
      {({ feed }, meta) =>
        feed === null ? (
          <div className="hn-loading-box">
            There is no folder here. <Link to="/filters">See your folders</Link>
          </div>
        ) : (
          <>
            <PageTitle name={feed.folder.name} />
            <StoryActionError actions={actions} />
            {meta.errors.length > 0 && (
              <div className="hn-banner hn-banner-warn" role="status">
                Couldn&apos;t refresh. Showing the last stories loaded.
              </div>
            )}
            <div className="hn-block hn-inline">
              <h1>{feed.folder.name}</h1>
              <span className="hn-hint">
                {describeFolder(feed.folder, filters.rules)} ·{" "}
                <Link to="/filters">edit</Link>
              </span>
            </div>
            <FilterStrip filters={tagFilters} stories={stories} />
            {feed.items.length === 0 ? (
              <p className="hn-loading-box">
                No recent stories match this folder yet.
              </p>
            ) : (
              <StoryListItems
                items={stories.visible}
                filters={tagFilters}
                focusedId={focusedId}
                viewer={props.viewer}
                actions={actions}
              />
            )}
          </>
        )
      }
    </LoadingBlock>
  );
}

export default function FolderPage(props: {
  readonly slug: string;
  readonly viewer: ViewerState | undefined;
}) {
  if (props.viewer === undefined) {
    return (
      <div className="hn-loading-box" role="status">
        Loading…
      </div>
    );
  }
  if (!props.viewer.authenticated) {
    return (
      <div className="hn-loading-box">
        <Link to="/login">Sign in</Link> to see your folders.
      </div>
    );
  }
  return (
    <FolderFeed key={props.slug} slug={props.slug} viewer={props.viewer} />
  );
}
