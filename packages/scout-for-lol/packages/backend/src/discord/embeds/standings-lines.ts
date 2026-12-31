import type { CompetitionStatus } from "@scout-for-lol/data";
import { truncateGraphemes } from "@shepherdjerred/text";

/** How many players a post names, placed or not. */
const MAX_NAMED = 10;
const MAX_NAME_LENGTH = 80;
/** Kept free for the line that counts everyone who is not named. */
const COUNT_LINE_LENGTH = 40;

/** A player's name as a post shows it, short enough for ten to fit. */
export function postedName(name: string): string {
  return truncateGraphemes(name, MAX_NAME_LENGTH);
}

/**
 * The standings of a post: a line for each placed player, then the players of a
 * rank competition who have no rank, without a place. At most ten are named, as
 * many as `limit` characters hold, and the ones without a rank who are not
 * named are counted.
 */
export function standingsLines(
  placed: readonly string[],
  unranked: readonly string[],
  { limit, status }: { limit: number; status: CompetitionStatus },
): { lines: string[]; placedShown: number } {
  const rank = status === "ACTIVE" ? "rank yet" : "rank recorded";
  const lines: string[] = [];
  let room = limit - COUNT_LINE_LENGTH;
  for (const line of [
    ...placed,
    ...unranked.map((name) => `• ${name} - No ${rank}`),
  ]) {
    room -= line.length + 1;
    if (room < 0 || lines.length === MAX_NAMED) break;
    lines.push(line);
  }
  const placedShown = Math.min(lines.length, placed.length);
  const more = unranked.length - (lines.length - placedShown);
  if (more > 0) {
    const have = more === 1 ? "has" : "have";
    lines.push(`${more.toString()} more ${have} no ${rank}`);
  }
  return { lines, placedShown };
}
