/** The words a competition's standings are said in. */
import {
  QueueTypeSchema,
  RankSchema,
  competitionQueuesToString,
  getChampionDisplayNameById,
  queueTypeToDisplayString,
  type CompetitionCriteria,
  type CompetitionQueueType,
} from "@scout-for-lol/data";
import { rankLabel } from "#src/lib/live/live-game.ts";
import { leaderWords } from "#src/lib/competitions/mine.ts";
import type { RouterOutputs } from "#src/lib/query/trpc.ts";

export type Standing = NonNullable<
  RouterOutputs["competition"]["leaderboard"]
>["entries"][number];

function unit(criteria: CompetitionCriteria, amount: number): string {
  const one = amount === 1;
  switch (criteria.type) {
    case "MOST_RANK_CLIMB":
      return criteria.aggregation === "SUM" ? " combined LP" : " LP";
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

/** A score as a number people read: win rates are percentages already. */
function rounded(amount: number): number {
  return Math.round(amount * 100) / 100;
}

/** A standing's score: "+104 LP", "34 wins", "Emerald I, 90 LP". */
export function scoreLabel(
  entry: Pick<Standing, "score" | "metadata">,
  criteria: CompetitionCriteria,
): string {
  const queue = QueueTypeSchema.safeParse(entry.metadata?.["winningQueue"]);
  // Which ladder counted only needs saying when more than one could.
  const suffix =
    queue.success && criteria.queues.length > 1
      ? ` · ${queueTypeToDisplayString(queue.data)}`
      : "";
  if (typeof entry.score !== "number") {
    const rank = RankSchema.parse(entry.score);
    return `${rankLabel(rank)}, ${rank.lp.toString()} LP${suffix}`;
  }
  const amount = rounded(entry.score);
  const sign = criteria.type === "MOST_RANK_CLIMB" && amount > 0 ? "+" : "";
  return `${sign}${amount.toString()}${unit(criteria, amount)}${suffix}`;
}

/** Everyone sharing first place, as a sentence names them. */
export function winners(
  entries: readonly Standing[],
): { first: Standing; who: string; tied: boolean } | undefined {
  const [first] = entries;
  if (first === undefined) return undefined;
  const top = entries.filter((entry) => entry.rank === first.rank);
  return {
    first,
    who:
      top.length > 2
        ? `${top.length.toString()} players`
        : top.map((entry) => entry.playerName).join(" and "),
    tied: top.length > 1,
  };
}

/** "RiverQuartz won with 34 wins.", or who tied. */
export function resultSentence(
  entries: readonly Standing[],
  criteria: CompetitionCriteria,
): string | undefined {
  const result = winners(entries);
  if (result === undefined) return undefined;
  const verb = result.tied ? "tied for first" : "won";
  return `${result.who} ${verb} with ${scoreLabel(result.first, criteria)}.`;
}

/** 0 to 1 against the leader, or nothing when scores aren't comparable. */
export function scoreShare(
  entry: Standing,
  leader: Standing | undefined,
): number | undefined {
  if (typeof entry.score !== "number" || typeof leader?.score !== "number") {
    return undefined;
  }
  if (leader.score <= 0) return undefined;
  return Math.min(1, Math.max(0, entry.score / leader.score));
}

/** How far `ahead` is in front of `behind`: "41 LP". Nothing for ranks. */
function gap(
  ahead: Standing,
  behind: Standing,
  criteria: CompetitionCriteria,
): string | undefined {
  if (typeof ahead.score !== "number" || typeof behind.score !== "number") {
    return undefined;
  }
  if (criteria.type === "HIGHEST_WIN_RATE") return undefined;
  const margin = rounded(ahead.score - behind.score);
  return `${margin.toString()}${unit(criteria, margin)}`;
}

/** "RiverQuartz leads by 41 LP", without its full stop. */
export function leaderPhrase(
  entries: readonly Standing[],
  criteria: CompetitionCriteria,
  myPlayerId: number | undefined,
): string | undefined {
  const lead = leaderWords(entries, myPlayerId);
  if (lead === undefined) return undefined;
  const { first, second, who, leads } = lead;
  if (second === undefined) return `${who} ${leads}`;
  if (first.rank === second.rank) {
    return `${who} and ${second.playerName} are level`;
  }
  const margin = gap(first, second, criteria);
  return margin === undefined
    ? `${who} ${leads} at ${scoreLabel(first, criteria)}`
    : `${who} ${leads} by ${margin}`;
}

export function ordinal(place: number): string {
  const tail = place % 100;
  if (tail >= 11 && tail <= 13) return `${place.toString()}th`;
  const suffix = ["th", "st", "nd", "rd"][place % 10] ?? "th";
  return `${place.toString()}${suffix}`;
}

/** "2nd, 12 LP ahead of TidalWren." Nothing when the viewer isn't placed. */
export function yourPlace(
  entries: readonly Standing[],
  criteria: CompetitionCriteria,
  myPlayerId: number | undefined,
): string | undefined {
  const index = entries.findIndex((entry) => entry.playerId === myPlayerId);
  const mine = entries[index];
  if (mine === undefined) return undefined;
  const place = ordinal(mine.rank);
  const below = entries[index + 1];
  const above = entries[index - 1];
  const other = below ?? above;
  if (other === undefined) return `${place}.`;
  if (other.rank === mine.rank) {
    return `${place}, level with ${other.playerName}.`;
  }
  const margin =
    below === undefined
      ? gap(other, mine, criteria)
      : gap(mine, other, criteria);
  if (margin === undefined) return `${place}.`;
  const side = below === undefined ? "behind" : "ahead of";
  return `${place}, ${margin} ${side} ${other.playerName}.`;
}

/** The rule in one sentence: "Gain the most LP in Ranked Solo/Duo." */
export function howToWin(criteria: CompetitionCriteria): string {
  const queues: readonly CompetitionQueueType[] = criteria.queues;
  const where = queues.includes("ALL")
    ? ""
    : ` in ${competitionQueuesToString(criteria.queues)}`;
  switch (criteria.type) {
    case "MOST_RANK_CLIMB":
      return criteria.aggregation === "SUM" && criteria.queues.length > 1
        ? `Gain the most combined LP${where}.`
        : `Gain the most LP${where}.`;
    case "HIGHEST_RANK":
      return criteria.aggregation === "SUM" && criteria.queues.length > 1
        ? `Reach the highest combined rank${where}.`
        : `Reach the highest rank${where}.`;
    case "MOST_GAMES_PLAYED":
      return `Play the most games${where}.`;
    case "MOST_WINS_PLAYER":
      return `Win the most games${where}.`;
    case "MOST_WINS_CHAMPION":
      return `Win the most games on ${getChampionDisplayNameById(criteria.championId)}${where}.`;
    case "HIGHEST_WIN_RATE":
      return `Best win rate${where}, ${criteria.minGames.toString()} games or more.`;
  }
}
