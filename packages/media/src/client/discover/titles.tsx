import { useState, type ReactNode } from "react";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useIsFetching } from "@tanstack/react-query";
import { queryClient } from "#client/api.ts";
import { classNames } from "#client/ui/class-names.ts";
import { PosterCard, PosterGrid } from "#client/ui/poster-card.tsx";
import { PosterGridSkeleton } from "#client/ui/skeleton.tsx";
import { ErrorState } from "#client/ui/states.tsx";
import {
  householdState,
  localDay,
  releaseDetail,
  titleAddress,
  type CatalogEntry,
} from "./card.ts";
import { CATALOG_QUERY_KEY, type CatalogList } from "./catalog-list.ts";
import styles from "./discover.module.css";

const cx = classNames(styles);

/** One catalog title as a poster card carrying what the household has. */
export function CatalogCard({
  entry,
  headingLevel,
  layout,
}: {
  entry: CatalogEntry;
  headingLevel: 2 | 3;
  layout: "grid" | "rail";
}) {
  const [today] = useState(() => localDay(new Date()));
  const { item, access } = entry;
  const household = householdState(item.library, access);
  return (
    <PosterCard
      to={titleAddress(item)}
      title={item.title}
      detail={releaseDetail(item, today)}
      note={household.note}
      posterPath={item.posterPath}
      state={household.state}
      invites={household.invites}
      watched={item.viewerWatch?.watched === true}
      headingLevel={headingLevel}
      layout={layout}
    />
  );
}

/**
 * Said once, above the titles, when Media could not check them against the
 * library: the cards carry no state, and this is why. The reader can still
 * open any title; the only thing to do about the check is to ask again. It
 * is said over an empty result too, so its words do not count on there being
 * titles under it.
 */
export function AccessNotice() {
  const checking = useIsFetching({ queryKey: [CATALOG_QUERY_KEY] }) > 0;
  return (
    <section className={cx("notice")} aria-labelledby="discover-access">
      <h2 className={cx("noticeTitle")} id="discover-access">
        Media could not confirm your Plex access just now
      </h2>
      <p className={cx("noticeBody")}>
        Until it can, Discover does not show what the library already has. You
        can still open any title. Check again in a few minutes; if this keeps
        happening, ask the library owner.
      </p>
      <button
        className="button"
        type="button"
        disabled={checking}
        onClick={() => {
          void queryClient.invalidateQueries({
            queryKey: [CATALOG_QUERY_KEY],
          });
        }}
      >
        {checking ? "Checking…" : "Check again"}
      </button>
    </section>
  );
}

export function CatalogFailure({
  error,
  what,
  onRetry,
  headingLevel = 2,
}: {
  error: unknown;
  what: string;
  onRetry: () => void;
  headingLevel?: 2 | 3;
}) {
  return (
    <ErrorState
      error={
        error instanceof Error ? error : new Error(Loaded.messageOf(error))
      }
      what={what}
      onRetry={onRetry}
      headingLevel={headingLevel}
    />
  );
}

export function CatalogRefreshNotice({ list }: { list: CatalogList }) {
  return (
    <div className={`${cx("refresh")} notice`}>
      <span role="status">
        The last refresh failed. Showing the last known results.
      </span>
      <button
        className="button"
        type="button"
        disabled={list.state.fetching}
        onClick={list.retry}
      >
        Try again
      </button>
    </div>
  );
}

/**
 * A search's results or a whole feed as a poster grid, with every state the
 * read can be in: loading, failed, empty, and more to come.
 */
export function CatalogGrid({
  list,
  label,
  what,
  headingLevel,
  empty,
}: {
  list: CatalogList;
  /** The grid's accessible name. */
  label: string;
  /** The grid as the start of a sentence, for its error state. */
  what: string;
  headingLevel: 2 | 3;
  /** Shown when the read succeeded and found nothing. */
  empty: ReactNode;
}) {
  return (
    <LoadingBlock
      values={{ results: list.state }}
      fallback={<PosterGridSkeleton label="Loading titles" count={20} />}
      delayMs={0}
      minDurationMs={0}
      renderError={([{ error }]) => (
        <CatalogFailure
          error={error}
          what={what}
          onRetry={list.retry}
          headingLevel={headingLevel}
        />
      )}
    >
      {({ results: { entries } }, meta) => {
        const refreshFailed = meta.errors.length > 0 && !list.nextPageFailed;
        return (
          <>
            {refreshFailed && <CatalogRefreshNotice list={list} />}
            {entries.length === 0 ? (
              empty
            ) : (
              <>
                <PosterGrid label={label} busy={list.placeholder}>
                  {entries.map(({ key, entry }) => (
                    <li key={key}>
                      <CatalogCard
                        entry={entry}
                        headingLevel={headingLevel}
                        layout="grid"
                      />
                    </li>
                  ))}
                </PosterGrid>
                {!refreshFailed && list.hasMore && (
                  <CatalogPagination list={list} />
                )}
              </>
            )}
          </>
        );
      }}
    </LoadingBlock>
  );
}

function CatalogPagination({ list }: { list: CatalogList }) {
  const label = list.loadingMore
    ? "Loading more…"
    : list.nextPageFailed
      ? "Retry loading more titles"
      : "Show more titles";
  return (
    <div className={cx("more")}>
      {list.nextPageFailed && (
        <span role="status">More titles could not load.</span>
      )}
      <button
        className="button"
        type="button"
        aria-disabled={list.state.fetching}
        onClick={list.loadMore}
      >
        {label}
      </button>
    </div>
  );
}
