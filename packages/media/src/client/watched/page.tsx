import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { EyeIcon, SearchXIcon } from "lucide-react";
import { Link, useSearchParams } from "react-router";
import {
  WatchedCatalogResponseSchema,
  type WatchedCatalogItem,
  type WatchedCatalogStats,
} from "#shared/watch-history/contract.ts";
import { readApi, STALE_TIME } from "#client/api.ts";
import { PageTitle } from "#client/components.tsx";
import { kindAndYear } from "#client/presentation/state-phrase.ts";
import { classNames } from "#client/ui/class-names.ts";
import { PosterCard, PosterGrid } from "#client/ui/poster-card.tsx";
import { PosterGridSkeleton } from "#client/ui/skeleton.tsx";
import { EmptyState, ErrorState } from "#client/ui/states.tsx";
import { WatchedFilters } from "./filters.tsx";
import {
  isWatchedFiltered,
  readWatchedView,
  WATCHED_DEFAULT,
  WATCHED_PAGE_SIZE,
  watchedApiPath,
  watchedItemHref,
  watchedItemNote,
  watchedParams,
  watchedSearch,
  type WatchedView,
} from "./view.ts";
import styles from "./watched.module.css";

const cx = classNames(styles);

function wholeNumber(value: number): string {
  return value.toLocaleString();
}

function yearOf(iso: string | null): string {
  if (iso === null) return "—";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "—" : String(date.getUTCFullYear());
}

function StatsStrip({ stats }: { stats: WatchedCatalogStats }) {
  return (
    <dl className={cx("stats")} aria-label="Watch summary">
      <div className={cx("stat")}>
        <dt>Movies</dt>
        <dd>{wholeNumber(stats.totalMovies)}</dd>
      </div>
      <div className={cx("stat")}>
        <dt>TV Shows</dt>
        <dd>{wholeNumber(stats.totalSeries)}</dd>
      </div>
      <div className={cx("stat")}>
        <dt>Total plays</dt>
        <dd>{wholeNumber(stats.totalPlays)}</dd>
      </div>
      <div className={cx("stat")}>
        <dt>History since</dt>
        <dd>{yearOf(stats.earliestWatchedAt)}</dd>
      </div>
    </dl>
  );
}

function WatchedCard({ item }: { item: WatchedCatalogItem }) {
  return (
    <PosterCard
      to={watchedItemHref(item)}
      title={item.title}
      detail={kindAndYear(item.kind, item.year)}
      note={watchedItemNote(item)}
      posterPath={item.posterPath}
      state={
        item.onDisk
          ? { label: "In library", tone: "ok" }
          : { label: "Off disk", tone: "neutral" }
      }
      headingLevel={2}
      layout="grid"
    />
  );
}

function WatchedGridSection({
  view,
  offset,
  onShowMore,
}: {
  view: WatchedView;
  offset: number;
  onShowMore: () => void;
}) {
  const key = watchedParams(view).toString();
  const query = useQuery({
    queryKey: ["watched", key, offset],
    staleTime: STALE_TIME.moderate,
    queryFn: async () => {
      const limit = WATCHED_PAGE_SIZE + offset;
      const params = watchedParams(view);
      params.set("limit", String(Math.min(limit, 100)));
      if (offset > 0 && limit > 100) {
        return readApi(
          watchedApiPath(view, offset),
          WatchedCatalogResponseSchema,
        );
      }
      return readApi(
        `/watched?${params.toString()}`,
        WatchedCatalogResponseSchema,
      );
    },
    placeholderData: (previous) => previous,
  });

  if (query.error !== null) {
    return (
      <ErrorState
        error={query.error}
        what="Your watched titles"
        onRetry={() => {
          void query.refetch();
        }}
      />
    );
  }
  if (query.isPending) {
    return <PosterGridSkeleton label="Loading watched titles" count={18} />;
  }
  const { items, stats, hasMore, totalCount } = query.data;
  const hasAnyHistory = stats.totalMovies + stats.totalSeries > 0;
  return (
    <>
      {hasAnyHistory && <StatsStrip stats={stats} />}
      {items.length === 0 ? (
        isWatchedFiltered(view) ? (
          <EmptyState
            icon={SearchXIcon}
            title="No watched titles match"
            action={
              <Link
                className="button"
                to={{ search: watchedSearch(WATCHED_DEFAULT) }}
                replace
                preventScrollReset
              >
                Clear filters
              </Link>
            }
          >
            Nothing you have watched fits these filters.
          </EmptyState>
        ) : (
          <EmptyState
            icon={EyeIcon}
            title="No watched history yet"
            action={
              <Link className="button primary" to="/discover">
                Browse Discover
              </Link>
            }
          >
            Movies and TV shows you watch in Plex appear here—even after they
            leave the library.
          </EmptyState>
        )
      ) : (
        <>
          <p className={cx("count")} role="status">
            Showing {wholeNumber(items.length)} of {wholeNumber(totalCount)}{" "}
            {totalCount === 1 ? "title" : "titles"}
          </p>
          <PosterGrid label="Watched titles" busy={query.isPlaceholderData}>
            {items.map((item) => (
              <li key={`${item.kind}-${String(item.tmdbId)}`}>
                <WatchedCard item={item} />
              </li>
            ))}
          </PosterGrid>
          {hasMore && (
            <div className={cx("more")}>
              <button
                className="button"
                type="button"
                disabled={query.isFetching}
                onClick={onShowMore}
              >
                {query.isFetching ? "Loading more…" : "Show more titles"}
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}

/**
 * Browsable poster grid of everything the signed-in user has ever watched,
 * including titles no longer on disk (click any off-disk title to open its
 * catalog page and re-request it).
 */
export function WatchedPage() {
  const [params, setParams] = useSearchParams();
  const view = readWatchedView(params);
  const [offset, setOffset] = useState(0);

  return (
    <>
      <div className={cx("header")}>
        <PageTitle title="Watched">
          <p>
            Every movie and series you have watched across Plex and Tautulli,
            including titles no longer on disk.
          </p>
        </PageTitle>
        <Link className="button" to="/history">
          View play log
        </Link>
      </div>
      <WatchedFilters
        view={view}
        onChange={(change) => {
          const current = readWatchedView(
            new URLSearchParams(globalThis.location.search),
          );
          setOffset(0);
          setParams(watchedSearch({ ...current, ...change }), {
            replace: true,
            preventScrollReset: true,
          });
        }}
      />
      <WatchedGridSection
        view={view}
        offset={offset}
        onShowMore={() => {
          setOffset((prev) => prev + WATCHED_PAGE_SIZE);
        }}
      />
    </>
  );
}
