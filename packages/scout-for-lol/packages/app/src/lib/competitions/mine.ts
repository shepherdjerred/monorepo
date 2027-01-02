/** The words and the choices behind "Your competitions". */
import {
  RankSchema,
  type CompetitionCriteria,
  type Rank,
} from "@scout-for-lol/data";
import { rankLabel } from "#src/lib/live/live-game.ts";
import type { RouterOutputs } from "#src/lib/query/trpc.ts";

export type MineCompetition =
  RouterOutputs["competition"]["mine"]["items"][number];
export type Standing = NonNullable<
  RouterOutputs["competition"]["leaderboard"]
>["entries"][number];

/** How many rows each section asks for at a time. */
export const COMPETITION_PAGE_SIZE = 20;
/** Finished competitions shown before "See all". */
export const FINISHED_PREVIEW = 3;

const DAY = 86_400_000;

export function competitionPath(item: MineCompetition): string {
  return `/g/${item.serverId}/competitions/${item.id.toString()}`;
}

function time(value: string | Date | null): number {
  return value === null ? Number.POSITIVE_INFINITY : new Date(value).getTime();
}

/** Running competitions, the viewer's own first, then the soonest to end. */
export function byUrgency(
  items: readonly MineCompetition[],
): MineCompetition[] {
  return items.toSorted(
    (a, b) =>
      Number(a.me === null) - Number(b.me === null) ||
      time(a.endDate) - time(b.endDate),
  );
}

export function byStart(items: readonly MineCompetition[]): MineCompetition[] {
  return items.toSorted((a, b) => time(a.startDate) - time(b.startDate));
}

export function byLatestEnd(
  items: readonly MineCompetition[],
): MineCompetition[] {
  return items.toSorted((a, b) => time(b.endDate) - time(a.endDate));
}

function midnight(date: Date): number {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  ).getTime();
}

/** Whole calendar days from `now` to `then`, in the viewer's time zone. */
export function daysUntil(then: Date, now: Date): number {
  return Math.round((midnight(then) - midnight(now)) / DAY);
}

/** "today", "tomorrow", "on Sunday" within a week, "on February 1" after. */
export function dayPhrase(then: Date, now: Date): string {
  const days = daysUntil(then, now);
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days > 1 && days < 7) {
    return `on ${then.toLocaleDateString("en-US", { weekday: "long" })}`;
  }
  return `on ${then.toLocaleDateString("en-US", { month: "long", day: "numeric" })}`;
}

export function playersLabel(count: number): string {
  return `${count.toString()} ${count === 1 ? "player" : "players"}`;
}

export function endsLine(item: MineCompetition, now: Date): string {
  if (item.endDate === null) return "";
  const end = new Date(item.endDate);
  const days = daysUntil(end, now);
  return days > 1
    ? `Ends in ${days.toString()} days`
    : `Ends ${dayPhrase(end, now)}`;
}

export function startsLine(item: MineCompetition, now: Date): string {
  if (item.startDate === null) return "";
  const phrase = dayPhrase(new Date(item.startDate), now);
  return `Starts ${phrase.replace(/^on /, "")}`;
}

/** "December", with the year once it is not this one. */
export function endedMonth(item: MineCompetition, now: Date): string {
  if (item.endDate === null) return "";
  const end = new Date(item.endDate);
  return end.toLocaleDateString("en-US", {
    month: "long",
    ...(end.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

function rankOf(score: Standing["score"]): Rank | undefined {
  const rank = RankSchema.safeParse(score);
  return rank.success ? rank.data : undefined;
}

function unit(criteria: CompetitionCriteria, amount: number): string {
  const one = amount === 1;
  switch (criteria.type) {
    case "MOST_RANK_CLIMB":
      return " LP";
    case "HIGHEST_RANK":
      return " ladder points";
    case "MOST_GAMES_PLAYED":
      return one ? " game" : " games";
    case "MOST_WINS_PLAYER":
    case "MOST_WINS_CHAMPION":
      return one ? " win" : " wins";
    case "HIGHEST_WIN_RATE":
      return "% win rate";
  }
}

/** A standing's score: "+104 LP", "34 wins", "62.5% win rate", "Emerald I". */
export function scoreLabel(
  score: Standing["score"],
  criteria: CompetitionCriteria,
): string {
  const rank = rankOf(score);
  if (rank !== undefined) return rankLabel(rank);
  if (typeof score !== "number") return "";
  const amount =
    criteria.type === "HIGHEST_WIN_RATE"
      ? Math.round(score * 1000) / 10
      : score;
  const sign = criteria.type === "MOST_RANK_CLIMB" && amount > 0 ? "+" : "";
  return `${sign}${amount.toString()}${unit(criteria, amount)}`;
}

/** First and second place, and how a sentence names whoever is first. */
export function leaderWords(
  entries: readonly Standing[],
  myPlayerId: number | undefined,
) {
  const [first, second] = entries;
  const you = first?.playerId === myPlayerId;
  return first === undefined
    ? undefined
    : {
        first,
        second,
        who: you ? "You" : first.playerName,
        leads: you ? "lead" : "leads",
      };
}

/** "RiverQuartz leads by 41 LP." */
export function leaderLine(
  entries: readonly Standing[],
  criteria: CompetitionCriteria,
  myPlayerId: number | undefined,
): string | undefined {
  const lead = leaderWords(entries, myPlayerId);
  if (lead === undefined) return undefined;
  const { first, second, who, leads } = lead;
  const rank = rankOf(first.score);
  if (rank !== undefined) return `${who} ${leads} at ${rankLabel(rank)}.`;
  if (second === undefined) return `${who} ${leads}.`;
  if (first.rank === second.rank) {
    return `${who} and ${second.playerName} are level.`;
  }
  if (typeof first.score !== "number" || typeof second.score !== "number") {
    return `${who} ${leads}.`;
  }
  if (criteria.type === "HIGHEST_WIN_RATE") {
    return `${who} ${leads} at ${scoreLabel(first.score, criteria)}.`;
  }
  const margin = first.score - second.score;
  return `${who} ${leads} by ${margin.toString()}${unit(criteria, margin)}.`;
}
