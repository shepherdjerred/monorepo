import { useParams } from "@tanstack/react-router";
import { z } from "zod";
import { Panel } from "@shepherdjerred/storm-theme/react";
import { formatSeasonalDates } from "@shepherdjerred/storm-theme/seasonal-calendar";
import {
  EVENTS_API_PATH,
  EventResponseSchema,
  type EventResponse,
  type EventTextBlock,
} from "@shepherdjerred/storm-stats/shared/next/events.ts";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import { Picture } from "@shepherdjerred/storm-stats/next/ui/picture.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import {
  isNotFoundError,
  useApiQuery,
} from "@shepherdjerred/storm-stats/web/api.ts";
import { ACTIVITY_LOOKS, eventPath } from "./event-art.ts";
import { EventHero } from "./event-hero.tsx";
import { Activities } from "./standings.tsx";
import "./events.css";

const LEADERS_SHOWN = 10;

const ParamsSchema = z.object({
  id: z.string().optional(),
  year: z.string().optional(),
});

function Block({ block }: { readonly block: EventTextBlock }) {
  return block.type === "text" ? (
    <p>{block.text}</p>
  ) : (
    <ul>
      {block.items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  );
}

function EventContentView({ data }: { readonly data: EventResponse }) {
  const { event, live, today } = data;
  const dates = formatSeasonalDates({ ...event, activities: [] });
  return (
    <>
      <PageHeader title={event.title}>
        <p className="eventDates">
          {dates}, {event.occurrence.year}
        </p>
      </PageHeader>
      <section className="stormPanel eventNow" aria-label="Where it stands">
        <EventHero event={event} today={today} />
        {live === null ? null : (
          <Activities event={event} live={live} shown={LEADERS_SHOWN} />
        )}
      </section>
      <Panel title="What to do" variant="minor">
        <ul className="eventRules">
          {event.activities.map((activity) => (
            <li key={activity.id}>
              <Picture
                file={ACTIVITY_LOOKS[activity.kind].picture}
                size={24}
                slot
              />
              <div>
                <h3>{activity.name}</h3>
                <p>{ACTIVITY_LOOKS[activity.kind].label}</p>
                {activity.rules.map((rule) => (
                  <p key={rule}>{rule}</p>
                ))}
              </div>
            </li>
          ))}
        </ul>
        <p>
          Event currency: {event.currency}. Check your progress with{" "}
          <code>/{event.command}</code>.
        </p>
      </Panel>
      <Panel title={`About ${event.title}`} variant="minor">
        <div className="eventAbout">
          {event.about.map((block) => (
            <Block key={JSON.stringify(block)} block={block} />
          ))}
        </div>
      </Panel>
      <p className="eventMore">
        <SiteLink href="/events#year">All events</SiteLink>
      </p>
    </>
  );
}

/** A year this site has nothing for, with a way to the one it does. */
function NoResults({ slug }: { readonly slug: string }) {
  const query = useApiQuery(`${EVENTS_API_PATH}/${slug}`, EventResponseSchema);
  return (
    <QueryRegion query={query} label="Loading the event">
      {({ event }) => (
        <p className="stormPanel statsState">
          Results for past years aren’t kept yet.{" "}
          <SiteLink href={eventPath(event)}>
            See {event.title} {event.occurrence.year}
          </SiteLink>
        </p>
      )}
    </QueryRegion>
  );
}

export function EventPage() {
  const { id = "", year = "" } = useParams({
    strict: false,
    select: (params) => ParamsSchema.parse(params),
  });
  const slug = encodeURIComponent(id);
  const query = useApiQuery(
    `${EVENTS_API_PATH}/${slug}/${encodeURIComponent(year)}`,
    EventResponseSchema,
  );
  if (
    query.state.status === "error" &&
    query.state.errors.some((entry) => isNotFoundError(entry.error))
  )
    return (
      <>
        <PageHeader />
        <NoResults slug={slug} />
      </>
    );
  const loaded =
    query.state.status === "done" || query.state.status === "degraded";
  return (
    <>
      {loaded ? null : <PageHeader />}
      <QueryRegion query={query} label="Loading the event">
        {(data) => <EventContentView data={data} />}
      </QueryRegion>
    </>
  );
}
