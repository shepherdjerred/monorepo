import { useCallback } from "react";
import { formatSeasonalDates } from "@shepherdjerred/storm-theme/seasonal-calendar";
import {
  daysBetween,
  startsIn,
} from "@shepherdjerred/storm-stats/shared/next/events-dates.ts";
import {
  EVENTS_API_PATH,
  EventsResponseSchema,
  type DatedEvent,
  type EventsResponse,
} from "@shepherdjerred/storm-stats/shared/next/events.ts";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import { Picture } from "@shepherdjerred/storm-stats/next/ui/picture.tsx";
import { useCurrentSection } from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { EventCalendar } from "./calendar.tsx";
import { eventPath, eventPicture } from "./event-art.ts";
import { EventHero } from "./event-hero.tsx";
import { HowEventsWork } from "./how-events-work.tsx";
import { eventsSections } from "./sections.ts";
import { Activities } from "./standings.tsx";
import { YearAhead } from "./year-ahead.tsx";
import "./events.css";

const LEADERS_SHOWN = 5;

/** Scrolls to the address's section once the data it sits in has arrived. */
function useScrollToSection() {
  const id = useCurrentSection(eventsSections)?.id;
  return useCallback(
    (content: HTMLDivElement | null) => {
      if (id !== undefined)
        content?.querySelector(`#${CSS.escape(id)}`)?.scrollIntoView();
    },
    [id],
  );
}

function NextUp({
  event,
  today,
}: {
  readonly event: DatedEvent;
  readonly today: string;
}) {
  return (
    <section className="stormSiteBlock" aria-labelledby="next-up">
      <h2 className="stormSiteBlockHeader" id="next-up">
        Next up
      </h2>
      <div className="stormSiteSidebarContent">
        <div className="eventNext">
          <Picture file={eventPicture(event.slug)} size={32} slot />
          <div>
            <SiteLink href={eventPath(event)}>{event.title}</SiteLink>
            <span>{formatSeasonalDates({ ...event, activities: [] })}</span>
          </div>
        </div>
        <p>{event.tagline}</p>
        <p>
          <b>
            {event.title}{" "}
            {startsIn(daysBetween(today, event.occurrence.firstDate))}.
          </b>
        </p>
      </div>
    </section>
  );
}

/** The running events, then any that ended and still have their shop open. */
function headliners({ events, live, today }: EventsResponse) {
  const running = events
    .filter(({ occurrence }) => occurrence.firstDate <= today)
    .map((event) => ({
      event,
      live:
        live.find(
          (run) =>
            run.slug === event.slug && run.year === event.occurrence.year,
        ) ?? null,
    }));
  const ended = live
    .filter((run) => run.lastDate < today)
    .flatMap((run) =>
      events
        .filter((event) => event.slug === run.slug)
        .map((event) => ({ event: { ...event, occurrence: run }, live: run })),
    );
  return [...running, ...ended];
}

function EventsContent({ data }: { readonly data: EventsResponse }) {
  const scrollToSection = useScrollToSection();
  const { events, today } = data;
  const now = headliners(data);
  const next = events.find(({ occurrence }) => occurrence.firstDate > today);
  return (
    <>
      {now.length === 0 ? (
        <>
          <PageHeader title="Events" />
          <p className="stormPanel statsState">
            No event is on right now.
            {next === undefined
              ? null
              : ` ${next.title} ${startsIn(daysBetween(today, next.occurrence.firstDate))}.`}
          </p>
        </>
      ) : null}
      <div ref={scrollToSection} className="eventLayout">
        <div className="eventMain">
          {now.map(({ event, live }, index) => (
            <section
              key={event.slug}
              className="stormPanel eventNow"
              aria-label={
                today > event.occurrence.lastDate
                  ? `${event.title}, ended, shop still open`
                  : `${event.title}, on now`
              }
            >
              <EventHero
                event={event}
                today={today}
                heading={index === 0 ? "h1" : "h2"}
              />
              <Activities event={event} live={live} shown={LEADERS_SHOWN} />
              <p className="eventMore">
                <SiteLink href={eventPath(event)}>
                  Everything in {event.title}
                </SiteLink>
              </p>
            </section>
          ))}
          <EventCalendar events={events} today={today} />
          <YearAhead events={events} today={today} />
          <HowEventsWork />
        </div>
        <div className="eventAside">
          {next === undefined ? null : <NextUp event={next} today={today} />}
          <section className="stormSiteBlock" aria-labelledby="good-to-know">
            <h2 className="stormSiteBlockHeader" id="good-to-know">
              Good to know
            </h2>
            <div className="stormSiteSidebarContent">
              <p>
                Days change at midnight Pacific. Unspent event currency expires
                once the event is over and its shop, if it has one, has closed.
              </p>
            </div>
          </section>
        </div>
      </div>
    </>
  );
}

export function EventsPage() {
  const query = useApiQuery(EVENTS_API_PATH, EventsResponseSchema);
  const loaded =
    query.state.status === "done" || query.state.status === "degraded";
  return (
    <>
      {loaded ? null : <PageHeader title="Events" />}
      <QueryRegion query={query} label="Loading events">
        {(data) => <EventsContent data={data} />}
      </QueryRegion>
    </>
  );
}
