import {
  formatCalendarDayLabel,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { loadServerState } from "@shepherdjerred/storm-stats/server/player-activity.ts";
import { toPacificDay } from "@shepherdjerred/storm-stats/server/time.ts";
import type { HighlightSource } from "./candidate.ts";

/** The most people ever on together. One person alone is not a crowd. */
export const peakHighlight: HighlightSource = (db) => {
  const { row } = loadServerState(db);
  const { peak_online_all_time: players, peak_online_at: at } = row;
  if (at === null || players < 2) return null;
  const day = toPacificDay(at);
  return {
    kind: "peak",
    day,
    highlight: {
      id: `peak ${day}`,
      title: `${formatInt(players)} players online at once`,
      text: `That was ${formatCalendarDayLabel(day)}, the most together since records began.`,
      href: "/server#activity",
      action: "Server and trends",
      player: null,
      item: null,
      backdrop: { kind: "world", world: "frontier", fromAbove: true },
    },
  };
};
