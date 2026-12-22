import { CalendarXIcon, SearchXIcon } from "lucide-react";
import { Link } from "react-router";
import { classNames } from "#client/ui/class-names.ts";
import { EmptyState } from "#client/ui/states.tsx";
import { Agenda } from "./agenda.tsx";
import styles from "./calendar.module.css";
import { monthLabel, monthOf, weekLabel, type CivilDate } from "./dates.ts";
import type { ReleaseDays } from "./events.ts";
import { MonthGrid } from "./month-grid.tsx";
import { ReleaseList } from "./release.tsx";
import {
  calendarViewOnDay,
  dayAnchor,
  isFiltered,
  type CalendarLayout,
  type CalendarView,
} from "./view.ts";

const cx = classNames(styles);

/** A period or TBA queue with no releases: what is missing and what to do next. */
export function NothingScheduled({
  view,
  layout,
  clearedSearch,
}: {
  view: CalendarView;
  layout: CalendarLayout;
  clearedSearch: string;
}) {
  const isTba = layout === "tba";
  const name = isTba
    ? "the TBA queue"
    : view.week === undefined
      ? monthLabel(view.month)
      : `the week of ${weekLabel(view.week)}`;
  if (isFiltered(view)) {
    return (
      <EmptyState
        icon={SearchXIcon}
        title="No releases match"
        action={
          <Link
            className="button"
            to={{ search: clearedSearch }}
            replace
            preventScrollReset
          >
            Clear filters
          </Link>
        }
      >
        Nothing in {name} fits these filters.
      </EmptyState>
    );
  }
  return (
    <EmptyState
      icon={CalendarXIcon}
      title={
        isTba
          ? "No unannounced releases"
          : `Nothing on the calendar for ${name}`
      }
      action={
        <Link className="button primary" to="/discover">
          Find something to watch
        </Link>
      }
    >
      {isTba
        ? "Upcoming movies and episodes without a confirmed date appear here until announced."
        : "Upcoming episodes of monitored series and releases of films you follow appear here."}
    </EmptyState>
  );
}

/** Dedicated TBA view: genuinely unreleased titles waiting for an announced date. */
export function TbaSection({
  releases,
  view,
  clearedSearch,
}: {
  releases: ReleaseDays;
  view: CalendarView;
  clearedSearch: string;
}) {
  if (releases.undated.length === 0) {
    return (
      <NothingScheduled
        view={view}
        layout="tba"
        clearedSearch={clearedSearch}
      />
    );
  }
  return (
    <section className={cx("tbaSection")} aria-label="Releases to be announced">
      <p className={cx("undatedNote")}>
        Upcoming films and episodes without a confirmed release date yet. Each
        moves onto the dated calendar once announced.
      </p>
      <ReleaseList
        events={releases.undated}
        label="Releases with no date yet"
      />
    </section>
  );
}

/** Main calendar content area: Month grid, Agenda, or dedicated TBA queue. */
export function CalendarBody(input: {
  releases: ReleaseDays;
  view: CalendarView;
  layout: CalendarLayout;
  grid: boolean;
  today: CivilDate;
  marked: CivilDate | null;
  placeholder: boolean;
  headingId: string;
  search: (next: CalendarView) => string;
  onShow: (next: CalendarView, day?: CivilDate | null) => void;
}) {
  const {
    releases,
    view,
    layout,
    grid,
    today,
    marked,
    placeholder,
    headingId,
    search,
    onShow,
  } = input;
  const cleared = search({
    ...view,
    kind: "all",
    status: "all",
    includeOwned: false,
  });
  if (layout === "tba") {
    return (
      <TbaSection releases={releases} view={view} clearedSearch={cleared} />
    );
  }
  const nothing = releases.days.size === 0;
  const empty =
    nothing && !placeholder ? (
      <NothingScheduled view={view} layout={layout} clearedSearch={cleared} />
    ) : null;
  if (nothing && !grid && layout !== "week") return empty;
  return (
    <>
      {grid ? (
        <MonthGrid
          month={view.month}
          week={view.week}
          today={today}
          marked={marked}
          releases={releases}
          busy={placeholder}
          labelledBy={headingId}
          agendaAddress={(date) => ({
            search: search({ ...view, month: monthOf(date), layout: "agenda" }),
            hash: dayAnchor(date),
          })}
          onLeave={(date) => {
            onShow(calendarViewOnDay(view, date));
          }}
        />
      ) : (
        <Agenda
          month={view.month}
          week={view.week}
          today={today}
          marked={marked}
          releases={releases}
          busy={placeholder}
        />
      )}
      {empty}
    </>
  );
}
