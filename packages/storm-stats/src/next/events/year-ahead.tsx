import {
  calendarMonthKey,
  formatSeasonalDates,
  readCalendarMonth,
} from "@shepherdjerred/storm-theme/seasonal-calendar";
import { Panel } from "@shepherdjerred/storm-theme/react";
import {
  daysBetween,
  inTime,
} from "@shepherdjerred/storm-stats/shared/next/events-dates.ts";
import type { DatedEvent } from "@shepherdjerred/storm-stats/shared/next/events.ts";
import { Picture } from "@shepherdjerred/storm-stats/next/ui/picture.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { monthPath, useCalendarMonth } from "./calendar.tsx";
import { eventAccent, eventPicture, eventScenery } from "./event-art.ts";

/** Every yearly event, soonest first. Each opens its month in the calendar. */
export function YearAhead({
  events,
  today,
}: {
  readonly events: readonly DatedEvent[];
  readonly today: string;
}) {
  const shown = calendarMonthKey(useCalendarMonth(today));
  return (
    <Panel
      id="year"
      title="The year ahead"
      note="Pick an event to see its month"
    >
      <ul className="eventYear">
        {events.map((event) => {
          const { firstDate } = event.occurrence;
          // An event that is on opens this month, though it may have begun last.
          const opens = firstDate > today ? firstDate : today;
          const month = readCalendarMonth(opens.slice(0, 7));
          if (month === undefined) throw new Error(`Not a day: ${opens}`);
          return (
            <li key={event.slug}>
              <SiteLink
                href={`${monthPath(month)}#calendar`}
                style={eventAccent(event.theme)}
                data-shown={calendarMonthKey(month) === shown}
              >
                <img
                  className="eventYearImage"
                  src={eventScenery(event.theme, "mobile")}
                  alt=""
                  loading="lazy"
                />
                <span className="eventYearText">
                  <b>
                    <Picture file={eventPicture(event.slug)} />
                    {event.title}
                  </b>
                  <span>
                    {formatSeasonalDates({ ...event, activities: [] })}
                  </span>
                  <span>
                    {firstDate <= today
                      ? "On now"
                      : inTime(daysBetween(today, firstDate))}
                  </span>
                </span>
              </SiteLink>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
