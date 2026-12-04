import { CompassIcon } from "lucide-react";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type { CatalogFeed } from "#shared/catalog/contract.ts";
import { FEED_COPY } from "#client/presentation/catalog.ts";
import { PosterRail, PosterRailStandIn } from "#client/ui/poster-rail.tsx";
import { Section } from "#client/ui/section.tsx";
import { PosterRailSkeleton } from "#client/ui/skeleton.tsx";
import { EmptyState } from "#client/ui/states.tsx";
import { useCatalogList, type CatalogList } from "./catalog-list.ts";
import {
  AccessNotice,
  CatalogCard,
  CatalogFailure,
  CatalogRefreshNotice,
} from "./titles.tsx";
import { FEED_ORDER, feedAddress } from "./view.ts";

/** A row shows a feed's first page; "See all" has the rest. */
const ROW_LENGTH = 20;

/**
 * Every feed's list. Each is read on its own, so one that fails leaves the
 * others standing; a feed the contract gains stops compiling here until it
 * has a row.
 */
function useFeeds(): Record<CatalogFeed, CatalogList> {
  return {
    trending: useCatalogList({ kind: "feed", feed: "trending" }),
    popular_movies: useCatalogList({ kind: "feed", feed: "popular_movies" }),
    popular_series: useCatalogList({ kind: "feed", feed: "popular_series" }),
    upcoming_movies: useCatalogList({ kind: "feed", feed: "upcoming_movies" }),
    on_the_air: useCatalogList({ kind: "feed", feed: "on_the_air" }),
  };
}

/** The read succeeded and the feed has nothing on it. */
function answeredEmpty({ state }: CatalogList): boolean {
  return state.status === "done" && state.data.entries.length === 0;
}

function FeedRow({ feed, list }: { feed: CatalogFeed; list: CatalogList }) {
  const { title } = FEED_COPY[feed];
  if (answeredEmpty(list)) return null;
  return (
    <Section
      title={title}
      {...(list.state.status === "error"
        ? {}
        : {
            link: {
              to: feedAddress(feed),
              text: "See all",
              label: `See all: ${title}`,
            },
          })}
    >
      <LoadingBlock
        values={{ feed: list.state }}
        fallback={<PosterRailSkeleton label={`Loading ${title}`} />}
        delayMs={0}
        minDurationMs={0}
        renderError={([{ error }]) => (
          <PosterRailStandIn>
            <CatalogFailure
              error={error}
              what={title}
              onRetry={list.retry}
              headingLevel={3}
            />
          </PosterRailStandIn>
        )}
      >
        {({ feed: { entries } }, meta) => (
          <>
            {meta.errors.length > 0 && !list.nextPageFailed && (
              <CatalogRefreshNotice list={list} />
            )}
            {entries.length > 0 && (
              <PosterRail label={title}>
                {entries.slice(0, ROW_LENGTH).map(({ key, entry }) => (
                  <li key={key}>
                    <CatalogCard entry={entry} headingLevel={3} layout="rail" />
                  </li>
                ))}
              </PosterRail>
            )}
          </>
        )}
      </LoadingBlock>
    </Section>
  );
}

/** The browse rows: what Discover shows when nothing is being searched for. */
export function DiscoverFeeds() {
  const feeds = useFeeds();
  const lists = FEED_ORDER.map((feed) => feeds[feed]);
  const first = feeds[FEED_ORDER[0]].state;
  // The catalog itself is down: one explanation, not one in every row.
  if (
    first.status === "error" &&
    lists.every((list) => list.state.status === "error")
  ) {
    return (
      <CatalogFailure
        error={first.errors[0].error}
        what="Discover"
        onRetry={() => {
          for (const list of lists) list.retry();
        }}
      />
    );
  }
  // Said whether or not any row has a title to show it on.
  const notice = lists.some((list) => list.accessStale) && <AccessNotice />;
  if (lists.every((list) => answeredEmpty(list))) {
    return (
      <>
        {notice}
        <EmptyState icon={CompassIcon} title="Nothing to browse right now">
          The lists of popular titles are empty at the moment. Search above for
          a film or series by name.
        </EmptyState>
      </>
    );
  }
  return (
    <>
      {notice}
      {FEED_ORDER.map((feed) => (
        <FeedRow key={feed} feed={feed} list={feeds[feed]} />
      ))}
    </>
  );
}
