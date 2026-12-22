import { Link } from "react-router";
import { Choice } from "#client/ui/choice.tsx";
import { classNames } from "#client/ui/class-names.ts";
import { SearchField } from "#client/ui/search-field.tsx";
import styles from "./watched.module.css";
import {
  isWatchedFiltered,
  WATCHED_DEFAULT,
  WATCHED_SEARCH_LIMIT,
  watchedSearch,
  type WatchedDiskFilter,
  type WatchedKindFilter,
  type WatchedSort,
  type WatchedView,
} from "./view.ts";

const cx = classNames(styles);

const KIND_LABELS: Record<WatchedKindFilter, string> = {
  all: "All titles",
  movie: "Movies",
  series: "TV Shows",
};

const DISK_LABELS: Record<WatchedDiskFilter, string> = {
  all: "All availability",
  on_disk: "In library",
  off_disk: "Not on disk",
};

const SORT_LABELS: Record<WatchedSort, string> = {
  recent: "Recently watched",
  most_watched: "Most watched",
  title: "Title",
  year: "Release year",
};

export function WatchedFilters({
  view,
  onChange,
}: {
  view: WatchedView;
  onChange: (change: Partial<WatchedView>) => void;
}) {
  return (
    <search aria-label="Filter watched titles">
      <form
        className={cx("filters")}
        onSubmit={(event) => {
          event.preventDefault();
        }}
      >
        <div className={cx("search")}>
          <SearchField
            label="Search watched titles"
            placeholder="Search watched titles"
            query={view.q}
            limit={WATCHED_SEARCH_LIMIT}
            onChange={(q) => {
              onChange({ q });
            }}
          />
        </div>
        <Choice
          label="Type"
          value={view.kind}
          values={["all", "movie", "series"]}
          labels={KIND_LABELS}
          resting="all"
          onChange={(kind) => {
            onChange({ kind });
          }}
        />
        <Choice
          label="Library status"
          value={view.onDisk}
          values={["all", "on_disk", "off_disk"]}
          labels={DISK_LABELS}
          resting="all"
          onChange={(onDisk) => {
            onChange({ onDisk });
          }}
        />
        <Choice
          label="Sort by"
          value={view.sort}
          values={["recent", "most_watched", "title", "year"]}
          labels={SORT_LABELS}
          resting="recent"
          onChange={(sort) => {
            onChange({ sort });
          }}
        />
        {isWatchedFiltered(view) && (
          <Link
            className={cx("clear")}
            to={{ search: watchedSearch(WATCHED_DEFAULT) }}
            replace
            preventScrollReset
          >
            Clear filters
          </Link>
        )}
      </form>
    </search>
  );
}
