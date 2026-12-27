import { z } from "zod";
export const BOARD_SIZE = 25;
const board = z.enum(["rwf", "arena", "survival"]);
export type Board = z.infer<typeof board>;
const page = z.coerce.number().int().positive().max(100_000).optional();
const columns = z.enum([
  "name",
  "matches",
  "wins",
  "winRate",
  "kills",
  "kdr",
  "bestWinStreak",
  "bestKillstreak",
  "arms",
  "accuracyPercent",
  "kitsOwned",
  "arena",
  "bestWave",
  "runs",
  "victories",
  "vaultsClaimed",
  "arenaId",
  "xp",
]);
export type BoardColumn = z.infer<typeof columns>;
export const MinigamesQuerySchema = z.strictObject({
  board: board.optional(),
  player: z.string().trim().min(1).max(64).optional(),
  group: z.string().min(1).max(128).optional(),
  page,
  order: columns.optional(),
  direction: z.enum(["ascending", "descending"]).optional(),
  matchPage: page,
});
export type MinigamesQuery = z.infer<typeof MinigamesQuerySchema>;

export const LeaderboardPageSchema = z.strictObject({
  total: z.number().int().nonnegative(),
  groups: z.array(z.string()),
  ranks: z.array(z.number().int().positive()),
});
export type LeaderboardPage = z.infer<typeof LeaderboardPageSchema>;

export function minigamesSearch(search: string) {
  const params = new URLSearchParams(search);
  const match = params.get("match");
  params.delete("tab");
  params.delete("match");
  const parsed = MinigamesQuerySchema.safeParse(Object.fromEntries(params));
  const query = parsed.success ? parsed.data : {};
  return {
    query,
    match: match !== null && /^[\w-]{1,128}$/u.test(match) ? match : null,
  };
}

export function boardSearch(
  query: MinigamesQuery,
  match: string | null = null,
) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== "") params.set(key, String(value));
  }
  if (match !== null) params.set("match", match);
  return params.toString();
}
