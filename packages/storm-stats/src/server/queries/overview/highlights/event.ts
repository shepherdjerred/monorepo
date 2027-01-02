import {
  formatCalendarDayLabel,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { loadOverviewEvent } from "@shepherdjerred/storm-stats/server/queries/overview/event.ts";
import { toPacificDay } from "@shepherdjerred/storm-stats/server/time.ts";
import type { HighlightSource } from "./candidate.ts";

/** The event running now, which always leads. */
export const eventHighlight: HighlightSource = (db, now) => {
  const [event] = loadOverviewEvent(db, now).events;
  if (event === undefined) return null;
  const names = new Intl.ListFormat("en-US").format(
    event.activities.map(({ name }) => name),
  );
  const reached = event.activities.find(
    ({ kind, total, target }) =>
      kind === "goal" && target > 0 && total >= target,
  );
  const sentences = [
    ...(names === "" ? [] : [`Join in: ${names}.`]),
    ...(reached === undefined
      ? []
      : [
          `${reached.name} has reached its goal of ${formatInt(reached.target)}.`,
        ]),
  ];
  return {
    kind: "event",
    day: toPacificDay(now),
    highlight: {
      id: `event ${event.id}`,
      title: `${event.title} is on until ${formatCalendarDayLabel(event.lastDay)}`,
      text: sentences.join(" "),
      href: "/events",
      action: "See the event",
      player: null,
      backdrop: { kind: "season" },
      item: null,
    },
  };
};
