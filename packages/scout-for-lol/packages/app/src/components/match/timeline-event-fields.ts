import {
  matchClock,
  participantName,
  teamName,
} from "#src/lib/player/match-review.ts";
import type { NumberedMatchTeam } from "#src/components/match/match-scoreboard.tsx";
import { getItemInfo } from "@scout-for-lol/data";

/** A player as the timeline names them, by the number Riot gives them. */
export type TimelinePlayer = { readonly id: number; readonly name: string };

export function timelinePlayers(
  participants: NumberedMatchTeam["participants"],
): TimelinePlayer[] {
  return participants.map((participant) => ({
    id: participant.participantId,
    name: participantName(participant),
  }));
}

export function timelinePlayerName(
  players: readonly TimelinePlayer[],
  id: number,
): string {
  // 0 is Riot's number for whatever is not a player: a minion or a turret.
  return players.find((player) => player.id === id)?.name ?? "Not a player";
}

/** "CHAMPION_KILL" as a person would write it. */
export function sentenceCase(code: string): string {
  const words = code.replaceAll("_", " ").toLowerCase();
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

const PLAYER_FIELDS: ReadonlyMap<string, string> = new Map([
  ["participant_id", "Player"],
  ["killer_id", "Killer"],
  ["victim_id", "Victim"],
  ["creator_id", "Placed by"],
]);
const TEAM_FIELDS: ReadonlyMap<string, string> = new Map([
  ["team_id", "Team"],
  ["killer_team_id", "Killer’s team"],
  ["winning_team_id", "Winner"],
]);
const ITEM_FIELDS: ReadonlyMap<string, string> = new Map([
  ["item_id", "Item"],
  ["before_id", "Item before"],
  ["after_id", "Item after"],
]);

/** Already in the event's title. */
const TITLE_FIELDS = new Set([
  "event_type",
  "event_timestamp_ms",
  "frame_timestamp_ms",
]);

function eventField(
  key: string,
  value: string | number,
  players: readonly TimelinePlayer[],
): [string, string] | null {
  if (TITLE_FIELDS.has(key)) return null;
  const player = PLAYER_FIELDS.get(key);
  if (player !== undefined)
    return [player, timelinePlayerName(players, Number(value))];
  const team = TEAM_FIELDS.get(key);
  if (team !== undefined)
    return Number(value) === 0 ? null : [team, teamName(Number(value))];
  const item = ITEM_FIELDS.get(key);
  if (item !== undefined)
    return Number(value) === 0
      ? null
      : [item, getItemInfo(Number(value))?.name ?? "Unknown item"];
  // A field that names something Scout cannot name has nothing to show.
  if (key === "puuid" || key.endsWith("_id")) return null;
  if (key === "real_timestamp_ms")
    return ["Date", new Date(value).toLocaleString()];
  return [
    sentenceCase(key),
    typeof value === "string" ? sentenceCase(value) : value.toLocaleString(),
  ];
}

/** Everything recorded about an event, with names in place of ids. */
export function timelineEventFields(
  event: Readonly<Record<string, string | number | null>>,
  players: readonly TimelinePlayer[],
): [string, string][] {
  return Object.entries(event).flatMap(([key, value]) => {
    const field = value === null ? null : eventField(key, value, players);
    return field === null ? [] : [field];
  });
}

export function timelineEventTitle(event: {
  readonly event_type: string;
  readonly event_timestamp_ms: number;
}): string {
  return `${matchClock(event.event_timestamp_ms)} · ${sentenceCase(event.event_type)}`;
}
