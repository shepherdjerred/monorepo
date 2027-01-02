import type { ReactNode } from "react";
import {
  daysBetween,
  shortDate,
  startsIn,
} from "@shepherdjerred/storm-stats/shared/next/events-dates.ts";
import type { DatedEvent } from "@shepherdjerred/storm-stats/shared/next/events.ts";
import { Picture } from "@shepherdjerred/storm-stats/next/ui/picture.tsx";
import { eventPicture, eventScenery } from "./event-art.ts";

/** Where the event stands today: days left, days to go, or its open shop. */
function Countdown({
  event,
  today,
}: {
  readonly event: DatedEvent;
  readonly today: string;
}) {
  const { firstDate, lastDate, shopUntil } = event.occurrence;
  if (today < firstDate) {
    const text = startsIn(daysBetween(today, firstDate));
    return (
      <p className="eventCount">
        {text.charAt(0).toUpperCase() + text.slice(1)}
      </p>
    );
  }
  if (today > lastDate) {
    return (
      <p className="eventCount">
        Ended. Shop open until {shortDate(shopUntil)}
      </p>
    );
  }
  const left = daysBetween(today, lastDate);
  return left === 0 ? (
    <p className="eventCount">Last day</p>
  ) : (
    <p className="eventCount">
      <b>{left}</b> {left === 1 ? "day left" : "days left"}
    </p>
  );
}

/** The event's picture, name, one-line description and countdown. */
export function EventHero({
  event,
  today,
  heading,
}: {
  readonly event: DatedEvent;
  readonly today: string;
  /** Left out where the page's title already names the event. */
  readonly heading?: "h1" | "h2";
}): ReactNode {
  const Heading = heading;
  return (
    <div className="eventHero">
      <picture>
        <source
          media="(max-width: 650px)"
          srcSet={eventScenery(event.theme, "mobile")}
        />
        <img
          className="eventHeroImage"
          src={eventScenery(event.theme, "desktop")}
          alt=""
        />
      </picture>
      <div className="eventHeroText">
        <Picture file={eventPicture(event.slug)} size={48} slot />
        <div>
          {Heading === undefined ? null : <Heading>{event.title}</Heading>}
          <p>{event.tagline}</p>
        </div>
        <Countdown event={event} today={today} />
      </div>
    </div>
  );
}
