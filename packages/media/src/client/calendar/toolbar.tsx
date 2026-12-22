import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { Link } from "react-router";
import { classNames } from "#client/ui/class-names.ts";
import { DateField } from "#client/ui/date-field.tsx";
import { Segmented } from "#client/ui/segmented.tsx";
import styles from "./calendar.module.css";
import {
  monthLabel,
  parseDate,
  shiftDays,
  shiftMonth,
  weekLabel,
  type CivilDate,
} from "./dates.ts";
import {
  activeMediaFilter,
  calendarViewOnDay,
  dayAnchor,
  MEDIA_KIND_FILTERS,
  type CalendarLayout,
  type CalendarMediaFilter,
  type CalendarView,
} from "./view.ts";

const cx = classNames(styles);

const MEDIA_FILTER_LABELS = {
  all: "All",
  movie: "Movies",
  series: "TV",
} as const satisfies Record<CalendarMediaFilter, string>;

const STEPS = [
  { by: -1, word: "Previous", icon: ChevronLeftIcon },
  { by: 1, word: "Next", icon: ChevronRightIcon },
] as const;

function periodLabel(view: CalendarView): string {
  return view.week === undefined
    ? monthLabel(view.month)
    : weekLabel(view.week);
}

/**
 * Previous, Next and Today link to calendar periods so Back undoes a step.
 * The All / Movies / TV filter, owned toggle, and date field refine the view.
 */
export function CalendarToolbar({
  view,
  layout,
  today,
  marked,
  headingId,
  keepsScroll,
  search,
  onChange,
}: {
  view: CalendarView;
  layout: CalendarLayout;
  today: CivilDate;
  /** The day the address marks, which the date field shows. */
  marked: CivilDate | null;
  /** The heading that names the displayed period and its grid. */
  headingId: string;
  /** Whether Today leaves the page where it is scrolled: the grid fits. */
  keepsScroll: boolean;
  search: (view: CalendarView) => string;
  onChange: (view: CalendarView, day?: CivilDate) => void;
}) {
  const week = view.week;
  const period = week === undefined ? "month" : "week";
  const current = calendarViewOnDay(view, today);
  const showingCurrent =
    week === undefined ? view.month === current.month : week === current.week;
  const selectedMedia = activeMediaFilter(view.kind);
  const isTba = layout === "tba";

  return (
    <div className={cx("toolbar")}>
      {isTba ? (
        <div className={cx("monthNav")}>
          <h2 className={cx("monthName")} id={headingId}>
            To be announced
          </h2>
        </div>
      ) : (
        <nav
          className={cx("monthNav")}
          aria-label={week === undefined ? "Month" : "Week"}
          data-period={period}
        >
          {STEPS.map((step) => {
            const next =
              week === undefined
                ? { ...view, month: shiftMonth(view.month, step.by) }
                : calendarViewOnDay(view, shiftDays(week, step.by * 7));
            return (
              <Link
                key={step.word}
                className={cx("step")}
                to={{ search: search(next) }}
                aria-label={`${step.word} ${period}, ${periodLabel(next)}`}
                preventScrollReset
              >
                <step.icon aria-hidden="true" />
              </Link>
            );
          })}
          <h2 className={cx("monthName")} id={headingId} aria-live="polite">
            {periodLabel(view)}
          </h2>
          <Link
            className={cx("today")}
            to={{
              search: search(current),
              hash: dayAnchor(today),
            }}
            aria-current={showingCurrent ? "true" : undefined}
            preventScrollReset={keepsScroll}
          >
            Today
          </Link>
        </nav>
      )}
      <div className={cx("filters")} role="group" aria-label="Filters">
        <Segmented
          label="Filter by media type"
          marks="true"
          segments={MEDIA_KIND_FILTERS.map((kind) => ({
            label: MEDIA_FILTER_LABELS[kind],
            to: { search: search({ ...view, kind }) },
            current: selectedMedia === kind,
          }))}
        />
        {!isTba && (
          <label className={cx("ownedToggle")}>
            <input
              type="checkbox"
              role="switch"
              className={cx("ownedInput")}
              checked={view.includeOwned}
              onChange={(event) => {
                onChange(
                  { ...view, includeOwned: event.currentTarget.checked },
                  week === undefined ? undefined : (marked ?? undefined),
                );
              }}
            />
            <span>Show already in library</span>
          </label>
        )}
        {!isTba && (
          <DateField
            label="Go to"
            name="Go to a date"
            value={marked}
            onChange={(value) => {
              const day = parseDate(value);
              if (day !== null) onChange(calendarViewOnDay(view, day), day);
            }}
          />
        )}
      </div>
    </div>
  );
}
