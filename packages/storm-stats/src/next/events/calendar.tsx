import { useLocation } from "@tanstack/react-router";
import {
  calendarDays,
  calendarMonthEvents,
  calendarMonthKey,
  formatCalendarMonth,
  formatSeasonalDates,
  readCalendarMonth,
  shiftCalendarMonth,
  type CalendarDay,
  type CalendarMonth,
  type SeasonalEvent,
} from "@shepherdjerred/storm-theme/seasonal-calendar";
import type { DatedEvent } from "@shepherdjerred/storm-stats/shared/next/events.ts";
import { Picture } from "@shepherdjerred/storm-stats/next/ui/picture.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import {
  ACTIVITY_LOOKS,
  eventAccent,
  eventPath,
  eventPicture,
  eventScenery,
} from "./event-art.ts";

const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

const DAY_LABEL = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "long",
  day: "numeric",
  timeZone: "UTC",
});

function calendarEvent(event: DatedEvent): SeasonalEvent {
  return { ...event, activities: event.activities.map(({ name }) => name) };
}

function monthOf(day: string): CalendarMonth {
  const month = readCalendarMonth(day.slice(0, 7));
  if (month === undefined) throw new Error(`Not a day: ${day}`);
  return month;
}

/** The month in the address, or today's. */
export function useCalendarMonth(today: string): CalendarMonth {
  const asked = useLocation({
    select: (location) => new URLSearchParams(location.searchStr).get("month"),
  });
  return readCalendarMonth(asked) ?? monthOf(today);
}

export function monthPath(month: CalendarMonth): string {
  return `/events?month=${calendarMonthKey(month)}`;
}

function Day({
  day,
  before,
  after,
  today,
  events,
}: {
  readonly day: CalendarDay;
  readonly before: CalendarDay | undefined;
  readonly after: CalendarDay | undefined;
  readonly today: string;
  readonly events: readonly DatedEvent[];
}) {
  const event = events.find(({ id }) => id === day.event?.id);
  const starts =
    before?.event?.id !== day.event?.id || new Date(day.date).getUTCDay() === 0;
  const ends =
    after?.event?.id !== day.event?.id || new Date(day.date).getUTCDay() === 6;
  const isToday = day.date === today;
  return (
    <td
      data-adjacent={!day.inMonth}
      aria-current={isToday ? "date" : undefined}
    >
      <time dateTime={day.date}>{day.day}</time>
      {isToday ? <span className="eventToday">Today</span> : null}
      {event === undefined ? null : (
        <SiteLink
          href={eventPath(event)}
          className="eventBar"
          style={eventAccent(event.theme)}
          data-starts={starts}
          data-ends={ends}
          // One link per week of an event is enough to tab through.
          {...(starts ? {} : { tabIndex: -1, "aria-hidden": true })}
          aria-label={`${event.title}, ${DAY_LABEL.format(new Date(day.date))}`}
        >
          {starts ? (
            <>
              <Picture file={eventPicture(event.slug)} />
              <span>{event.title}</span>
            </>
          ) : null}
        </SiteLink>
      )}
    </td>
  );
}

function MonthEvent({ event }: { readonly event: DatedEvent }) {
  return (
    <li>
      <article className="eventCard" style={eventAccent(event.theme)}>
        <img src={eventScenery(event.theme, "mobile")} alt="" loading="lazy" />
        <div>
          <h3>{event.title}</h3>
          <p className="eventDates">
            {formatSeasonalDates(calendarEvent(event))}
          </p>
          <p>{event.tagline}</p>
          <ul aria-label={`${event.title} activities`}>
            {event.activities.map((activity) => (
              <li key={activity.id}>
                <Picture file={ACTIVITY_LOOKS[activity.kind].picture} />
                <span>
                  <b>{activity.name}</b>
                  <span>{ACTIVITY_LOOKS[activity.kind].label}</span>
                </span>
              </li>
            ))}
          </ul>
          <SiteLink href={eventPath(event)}>About {event.title}</SiteLink>
        </div>
      </article>
    </li>
  );
}

function nextAfter(
  month: CalendarMonth,
  events: readonly SeasonalEvent[],
): SeasonalEvent | undefined {
  for (let offset = 1; offset <= 12; offset += 1) {
    const found = calendarMonthEvents(
      shiftCalendarMonth(month, offset),
      events,
    )[0];
    if (found !== undefined) return found;
  }
  return undefined;
}

/** One month of the yearly events, and what's in it. */
export function EventCalendar({
  events,
  today,
}: {
  readonly events: readonly DatedEvent[];
  readonly today: string;
}) {
  const month = useCalendarMonth(today);
  const dates = events.map((event) => calendarEvent(event));
  const days = calendarDays(month, dates);
  const shown = calendarMonthEvents(month, dates).flatMap(({ id }) =>
    events.filter((event) => event.id === id),
  );
  const next = shown.length === 0 ? nextAfter(month, dates) : undefined;
  const label = formatCalendarMonth(month);
  return (
    <section
      id="calendar"
      className="stormPanel eventCalendar"
      aria-labelledby="calendar-month"
    >
      <div className="eventCalendarControls">
        <SiteLink
          className="statsButton eventArrow"
          href={monthPath(shiftCalendarMonth(month, -1))}
          aria-label="Previous month"
        >
          ‹
        </SiteLink>
        <SiteLink
          className="statsButton eventArrow"
          href={monthPath(shiftCalendarMonth(month, 1))}
          aria-label="Next month"
        >
          ›
        </SiteLink>
        <h2 id="calendar-month" aria-live="polite">
          {label}
        </h2>
        <SiteLink className="statsButton" href={monthPath(monthOf(today))}>
          Today
        </SiteLink>
      </div>
      <table className="eventGrid" aria-label={`${label}, Pacific time`}>
        <thead>
          <tr>
            {WEEKDAYS.map((name) => (
              <th key={name} scope="col" abbr={name}>
                {name.slice(0, 3)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: days.length / 7 }, (_, week) => (
            <tr key={days[week * 7]?.date}>
              {days.slice(week * 7, week * 7 + 7).map((day, index) => (
                <Day
                  key={day.date}
                  day={day}
                  before={days[week * 7 + index - 1]}
                  after={days[week * 7 + index + 1]}
                  today={today}
                  events={events}
                />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {shown.length === 0 ? (
        <p className="eventNone">
          No events this month.
          {next === undefined
            ? null
            : ` The next one is ${next.title}, ${formatSeasonalDates(next)}.`}
        </p>
      ) : (
        <ul className="eventCards">
          {shown.map((event) => (
            <MonthEvent key={event.id} event={event} />
          ))}
        </ul>
      )}
    </section>
  );
}
