import { z } from "zod";
import { STORM_SKILLS } from "@shepherdjerred/storm-stats/shared/contract.ts";

export const LEADERBOARDS_API = "/api/v1/leaderboards/:board";

/** Also the section ids of the page: `/leaderboards#kills`. */
export const BOARD_IDS = [
  "playtime",
  "survival",
  "blocks",
  "ores",
  "elytra",
  "fish",
  "trades",
  "advancements",
  "quests",
  "tracks",
  "spells",
  "skills",
  "kills",
  "mobs",
  "bosses",
  "search-and-destroy",
  "colosseum",
  "survival-arena",
  "crystals",
] as const;
export type BoardId = (typeof BOARD_IDS)[number];

export const BoardIdSchema = z.enum(BOARD_IDS);
/** The `skills` board ranks one skill, named by `?skill=`. */
export const SkillSchema = z.enum(STORM_SKILLS).default("mining");

export const BOARD_ROWS = 20;

const BoardRowSchema = z.strictObject({
  uuid: z.string(),
  name: z.string(),
  skinHash: z.string().nullable(),
  /** Only on the boards that name it under the top three. */
  town: z.string().nullable(),
  /** What the board is ranked by. */
  value: z.number(),
  /** The board's other columns, by key. */
  details: z.record(z.string(), z.union([z.number(), z.string(), z.null()])),
});
export type BoardRow = z.infer<typeof BoardRowSchema>;

/** Best first; a row's place is its position. */
export const LeaderboardSchema = z.strictObject({
  rows: z.array(BoardRowSchema).max(BOARD_ROWS),
});
export type Leaderboard = z.infer<typeof LeaderboardSchema>;
