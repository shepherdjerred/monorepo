import { useMemo, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import {
  DEFAULT_ACCOUNT_PREFERENCES,
  type AccountPreferences,
  type ChronoFilter,
  type StoryItem,
  type ViewerState,
} from "@shepherdjerred/orange/shared/types.ts";
import {
  FilterStrip,
  StoryTags,
} from "@shepherdjerred/orange/client/components/filter-strip.tsx";
import { storyHref } from "@shepherdjerred/orange/client/components/story-links.tsx";
import { UserBadge } from "@shepherdjerred/orange/client/components/user-badge.tsx";
import {
  openStoryTarget,
  useKeyboardShortcuts,
} from "@shepherdjerred/orange/client/lib/keyboard.ts";
import {
  evaluateStoryFilters,
  type ActiveFilter,
} from "@shepherdjerred/orange/client/lib/filters.ts";
import {
  useFilteredStories,
  useFilters,
} from "@shepherdjerred/orange/client/lib/use-filters.ts";
import {
  formatCalendarDayLabel,
  localCalendarDayKey,
} from "@shepherdjerred/orange/client/lib/time.ts";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";

const FILTER_OPTIONS: readonly {
  readonly value: ChronoFilter;
  readonly label: string;
}[] = [
  { value: "top10", label: "top 10" },
  { value: "top20", label: "top 20" },
  { value: "top50pct", label: "top 50%" },
  { value: "homepage", label: "homepage" },
  { value: "all", label: "all" },
];

const CHRONO_PAGE_SIZE = 80;

type IndexedStory = {
  readonly story: StoryItem;
  readonly index: number;
};

function ChronoFilterBar(props: {
  readonly activeFilter: ChronoFilter;
  readonly onSelectFilter: (filter: ChronoFilter) => void;
}) {
  return (
    <div className="hn-chrono-bar">
      <div
        className="hn-filter-pills"
        role="group"
        aria-label="Peak rank filter"
      >
        {FILTER_OPTIONS.map((opt) => (
          <button
            key={opt.value}
            type="button"
            className={
              props.activeFilter === opt.value ? "hn-pill is-active" : "hn-pill"
            }
            aria-pressed={props.activeFilter === opt.value}
            onClick={() => {
              props.onSelectFilter(opt.value);
            }}
          >
            {opt.label}
          </button>
        ))}
      </div>
      <span style={{ fontSize: "11.5px", color: "var(--hn-ink-meta)" }}>
        comments · points · chronological by peak HN rank
      </span>
    </div>
  );
}

function ChronoRow(props: {
  readonly story: StoryItem;
  readonly isFocused: boolean;
  readonly prefs: AccountPreferences;
  readonly filters: readonly ActiveFilter[];
  readonly authenticated: boolean;
}) {
  const { story, prefs } = props;
  const { dimmed, tags } = evaluateStoryFilters(
    story.categoryScores,
    props.filters,
  );
  const isTop10 = story.bestRank !== null && story.bestRank <= 10;
  const rowClasses = [
    "hn-chrono-row",
    props.isFocused ? "is-focused" : "",
    story.visited ? "is-visited" : "",
    dimmed ? "is-dimmed" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <li className={rowClasses}>
      <Link
        to="/item/$id"
        params={{ id: String(story.id) }}
        className="hn-chrono-stat"
        title={`${String(story.descendants)} comments`}
      >
        {story.descendants}
        {story.newCommentsCount > 0 && (
          <span className="hn-new-delta">+{story.newCommentsCount}</span>
        )}
      </Link>

      <span
        className={isTop10 ? "hn-chrono-stat is-top10" : "hn-chrono-stat"}
        title={
          story.bestRank === null
            ? `${String(story.score)} points`
            : `${String(story.score)} points · peak rank #${String(story.bestRank)}`
        }
      >
        {story.score}
      </span>

      <div className="hn-story-body">
        <div className="hn-story-title-line">
          {story.url === null ? (
            <Link
              to="/item/$id"
              params={{ id: String(story.id) }}
              className="hn-story-title-link"
            >
              {story.title}
            </Link>
          ) : (
            <a
              href={storyHref(story.url, prefs)}
              className="hn-story-title-link"
              rel="noopener noreferrer"
              target={prefs.openExternalInNewTab ? "_blank" : undefined}
            >
              {story.title}
            </a>
          )}
          {story.domain !== null && (
            <span className="hn-story-domain">({story.domain})</span>
          )}
          <StoryTags tags={tags} />
          {story.authorNote !== null && (
            <span style={{ marginLeft: "6px" }}>
              <UserBadge
                username={story.by}
                note={story.authorNote}
                authenticated={props.authenticated}
              />
            </span>
          )}
        </div>
      </div>
    </li>
  );
}

function ChronoDayGroup(props: {
  readonly dayKey: string;
  readonly entries: readonly IndexedStory[];
  readonly focusIdx: number;
  readonly prefs: AccountPreferences;
  readonly filters: readonly ActiveFilter[];
  readonly authenticated: boolean;
}) {
  return (
    <section className="hn-chrono-day">
      <h2 className="hn-chrono-day-header">
        {formatCalendarDayLabel(props.dayKey)}
      </h2>
      <ul className="hn-chrono-list">
        {props.entries.map(({ story, index }) => (
          <ChronoRow
            key={story.id}
            story={story}
            isFocused={index === props.focusIdx}
            prefs={props.prefs}
            filters={props.filters}
            authenticated={props.authenticated}
          />
        ))}
      </ul>
    </section>
  );
}

export function ChronoPage(props: {
  readonly filter: ChronoFilter | undefined;
  readonly viewer: ViewerState | undefined;
}) {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const prefs =
    props.viewer?.account?.preferences ?? DEFAULT_ACCOUNT_PREFERENCES;
  const activeFilter: ChronoFilter = props.filter ?? prefs.chronoFilter;
  const [focusIdx, setFocusIdx] = useState(-1);

  const query = useInfiniteQuery(
    trpc.feeds.chrono.infiniteQueryOptions(
      { filter: activeFilter, limit: CHRONO_PAGE_SIZE },
      { getNextPageParam: (lastPage) => lastPage.nextBeforeTimeIso },
    ),
  );
  const loaded = Loaded.fromQuery(query);

  const items = useMemo(
    () => query.data?.pages.flatMap((page) => page.items) ?? [],
    [query.data],
  );
  const filters = useFilters(props.viewer);
  const stories = useFilteredStories(items, filters.active);
  const visibleItems = stories.visible;

  const groupedByDay = useMemo(() => {
    const groups = new Map<string, IndexedStory[]>();
    for (const [index, story] of visibleItems.entries()) {
      const dayKey = localCalendarDayKey(story.time);
      const bucket = groups.get(dayKey);
      if (bucket === undefined) {
        groups.set(dayKey, [{ story, index }]);
      } else {
        bucket.push({ story, index });
      }
    }
    return [...groups.entries()];
  }, [visibleItems]);

  const shortcuts = useMemo(
    () => ({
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
      o: () => {
        const story = visibleItems[focusIdx];
        if (story === undefined) return;
        openStoryTarget(story, prefs.xMirrorPreference, (id) => {
          void navigate({ to: "/item/$id", params: { id } });
        });
      },
      c: () => {
        const story = visibleItems[focusIdx];
        if (story === undefined) return;
        void navigate({ to: "/item/$id", params: { id: String(story.id) } });
      },
    }),
    [visibleItems, focusIdx, navigate, prefs.xMirrorPreference],
  );
  useKeyboardShortcuts(shortcuts);

  return (
    <div>
      <h1 className="sr-only">Orange — Chronological</h1>
      <ChronoFilterBar
        activeFilter={activeFilter}
        onSelectFilter={(filter) => {
          void navigate({ to: "/chrono", search: { filter } });
        }}
      />

      <LoadingBlock values={{ chrono: loaded }}>
        {(_values, meta) => (
          <>
            {meta.errors.length > 0 && (
              <div className="hn-banner hn-banner-warn" role="status">
                Showing cached chronological snapshot — refresh failed.
              </div>
            )}

            <FilterStrip filters={filters.active} stories={stories} />

            {items.length === 0 ? (
              <p className="hn-loading-box">
                No stories match the <strong>{activeFilter}</strong> peak-rank
                filter yet. Try <strong>homepage</strong> or{" "}
                <strong>all</strong>.
              </p>
            ) : (
              groupedByDay.map(([dayKey, entries]) => (
                <ChronoDayGroup
                  key={dayKey}
                  dayKey={dayKey}
                  entries={entries}
                  focusIdx={focusIdx}
                  prefs={prefs}
                  filters={filters.active}
                  authenticated={props.viewer?.authenticated === true}
                />
              ))
            )}

            {query.hasNextPage && (
              <div className="hn-pagination">
                <button
                  type="button"
                  className="hn-btn"
                  disabled={query.isFetchingNextPage}
                  onClick={() => {
                    void query.fetchNextPage();
                  }}
                >
                  {query.isFetchingNextPage ? "Loading…" : "Load more days"}
                </button>
              </div>
            )}
          </>
        )}
      </LoadingBlock>
    </div>
  );
}
