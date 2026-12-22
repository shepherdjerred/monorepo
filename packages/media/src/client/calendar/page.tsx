import { useId } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { Notice, PageTitle } from "#client/components.tsx";
import { classNames } from "#client/ui/class-names.ts";
import { Segmented } from "#client/ui/segmented.tsx";
import { ErrorState } from "#client/ui/states.tsx";
import { useMediaQuery } from "#client/ui/use-media-query.ts";
import styles from "./calendar.module.css";
import { firstDay, localToday, monthOf, type CivilDate } from "./dates.ts";
import { CalendarBody } from "./empty-views.tsx";
import { releaseDays, type ReleaseDays } from "./events.ts";
import { calendarRead } from "./reads.ts";
import { CalendarSkeleton } from "./skeleton.tsx";
import { CalendarToolbar } from "./toolbar.tsx";
import {
  anchoredDay,
  calendarSearch,
  calendarViewOnDay,
  dayAnchor,
  LAYOUTS,
  readCalendarView,
  visibleRange,
  type CalendarLayout,
  type CalendarView,
} from "./view.ts";

const cx = classNames(styles);
const ROOM_FOR_A_MONTH = "(min-width: 761px)";
const LAYOUT_NAMES = {
  agenda: "Agenda",
  week: "Week",
  month: "Month",
  tba: "TBA",
} as const satisfies Record<CalendarLayout, string>;

function noReleases(releases: ReleaseDays, layout: CalendarLayout): boolean {
  return layout === "tba"
    ? releases.undated.length === 0
    : releases.days.size === 0;
}

function nextLayoutSearch(input: {
  view: CalendarView;
  layout: CalendarLayout;
  nextLayout: CalendarLayout;
  today: CivilDate;
  marked: CivilDate | null;
  range: { from: CivilDate; to: CivilDate } | null;
}): string {
  const { view, layout, nextLayout, today, marked, range } = input;
  const next = { ...view, layout: nextLayout };
  if (nextLayout === layout || (layout !== "week" && nextLayout !== "week")) {
    return calendarSearch(next, today);
  }
  const inRange = (date: CivilDate) =>
    range !== null && date >= range.from && date <= range.to;
  const currentDay =
    view.week === undefined
      ? view.month === monthOf(today)
        ? today
        : firstDay(view.month)
      : inRange(today)
        ? today
        : view.week;
  const day = marked !== null && inRange(marked) ? marked : currentDay;
  return calendarSearch(calendarViewOnDay(next, day), today);
}

/**
 * The household's calendar: upcoming episodes of monitored series and
 * theatrical, digital, and disc releases of followed films. Supports Agenda,
 * Week, Month, and a dedicated TBA tab.
 */
export function CalendarPage() {
  const [params] = useSearchParams();
  const { hash } = useLocation();
  const navigate = useNavigate();
  const periodHeading = useId();
  const wide = useMediaQuery(ROOM_FOR_A_MONTH);

  const today = localToday();
  const view = readCalendarView(params, today);
  const layout = view.layout ?? (wide ? "month" : "agenda");
  const marked = anchoredDay(hash);
  const grid = layout === "month" || (layout === "week" && wide);
  const range =
    layout === "tba" ? null : visibleRange(view.month, layout, view.week);
  const search = (next: CalendarView) => calendarSearch(next, today);
  const inRange = (date: CivilDate) =>
    range !== null && date >= range.from && date <= range.to;

  const apiView =
    layout === "tba" ? "tba" : layout === "month" ? "month" : "upcoming";
  const calendar = useQuery(
    calendarRead(
      {
        kind: view.kind,
        status: view.status,
        includeOwned: view.includeOwned,
        view: apiView,
      },
      range,
    ),
  );
  const placeholder = calendar.isPlaceholderData;
  const retry = () => {
    void calendar.refetch({ cancelRefetch: false });
  };

  const outcome = Loaded.fromQueryOutcome(calendar);
  const tbaCount = outcome.status === "done" ? outcome.data.tbaCount : 0;

  const periodReleases = Loaded.flatMap(
    Loaded.fromQueryOutcome(calendar),
    ({ events }) => {
      const filtered =
        layout === "tba"
          ? events.filter((event) => event.date === null)
          : events.filter(
              (event) => event.date !== null && inRange(event.date),
            );
      const days = releaseDays(filtered);
      return placeholder &&
        !grid &&
        layout !== "week" &&
        noReleases(days, layout)
        ? Loaded.loading()
        : Loaded.done(days);
    },
  );

  function show(next: CalendarView, day: CivilDate | null = null) {
    void navigate(
      { search: search(next), hash: day === null ? "" : dayAnchor(day) },
      { replace: true, preventScrollReset: true },
    );
  }

  return (
    <>
      <div className={cx("header")}>
        <PageTitle title="Calendar">
          <p>
            Upcoming episodes of monitored series and US theatrical, digital,
            and disc releases for films you follow. Dates can change.
          </p>
        </PageTitle>
        <Segmented
          label="Calendar layout"
          marks="true"
          segments={LAYOUTS.map((value) => ({
            label: LAYOUT_NAMES[value],
            to: {
              search: nextLayoutSearch({
                view,
                layout,
                nextLayout: value,
                today,
                marked,
                range,
              }),
              hash: value === "tba" ? "" : hash,
            },
            current: layout === value,
            ...(value === "tba" && tbaCount > 0
              ? {
                  count: {
                    value: tbaCount,
                    label:
                      tbaCount === 1
                        ? "1 unannounced release"
                        : `${String(tbaCount)} unannounced releases`,
                  },
                }
              : {}),
          }))}
        />
      </div>
      <CalendarToolbar
        view={view}
        layout={layout}
        today={today}
        marked={marked}
        headingId={periodHeading}
        keepsScroll={grid}
        search={search}
        onChange={show}
      />
      <LoadingBlock
        values={{ releases: periodReleases }}
        fallback={
          <CalendarSkeleton month={view.month} week={view.week} grid={grid} />
        }
        delayMs={0}
        minDurationMs={0}
        renderError={([{ error }]) => (
          <ErrorState
            error={
              error instanceof Error
                ? error
                : new Error(Loaded.messageOf(error))
            }
            what="The calendar"
            onRetry={retry}
          />
        )}
      >
        {({ releases }, meta) => (
          <>
            {meta.errors.length > 0 && (
              <Notice>
                The last refresh failed. Showing the last known calendar.{" "}
                <button
                  className="button"
                  type="button"
                  onClick={retry}
                  disabled={meta.fetching}
                >
                  Try again
                </button>
              </Notice>
            )}
            <CalendarBody
              releases={releases}
              view={view}
              layout={layout}
              grid={grid}
              today={today}
              marked={marked}
              placeholder={placeholder}
              headingId={periodHeading}
              search={search}
              onShow={show}
            />
          </>
        )}
      </LoadingBlock>
    </>
  );
}
