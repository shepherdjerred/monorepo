import { z } from "zod";
import { PlayerUuidSchema } from "@shepherdjerred/storm-stats/shared/contract.ts";
import { AdvancementTabSchema } from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";

// What the Adventure page reads, one answer per part of the page.

export const ADVENTURE_API = {
  firsts: "/api/v1/adventure/firsts",
  records: "/api/v1/adventure/records",
  unlocks: "/api/v1/adventure/unlocks",
  shards: "/api/v1/adventure/shards",
  spells: "/api/v1/adventure/spells",
  quests: "/api/v1/adventure/quests",
  mobs: "/api/v1/adventure/mobs",
} as const;

const count = z.number().int().nonnegative();

export const AdventurePlayerSchema = z.object({
  uuid: PlayerUuidSchema,
  name: z.string(),
  skinHash: z.string().nullable(),
});
export type AdventurePlayer = z.infer<typeof AdventurePlayerSchema>;

const player = AdventurePlayerSchema;
/** A Pacific day, as `2026-12-24`. */
const day = z.iso.date();

export const FirstSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("shard"),
    tier: count,
    claim: z.object({ player, day, item: z.string() }).nullable(),
  }),
  z.object({
    kind: z.literal("colosseum"),
    claim: z.object({ player, day, others: count }).nullable(),
  }),
  z.object({
    kind: z.literal("skill"),
    claim: z.object({ player, day, skill: z.string() }).nullable(),
  }),
  z.object({
    kind: z.literal("elder"),
    claim: z.object({ player, day }).nullable(),
  }),
  z.object({
    kind: z.literal("track"),
    claim: z.object({ player, day, track: z.string() }).nullable(),
    /** The highest track level anyone has, while nobody has the last one. */
    best: count,
  }),
]);
export type First = z.infer<typeof FirstSchema>;
export const FirstsResponseSchema = z.object({ firsts: z.array(FirstSchema) });

export const RECORD_IDS = [
  "playtime",
  "elytra",
  "fish",
  "trades",
  "mobs",
  "advancements",
] as const;
export const RecordSchema = z.object({
  id: z.enum(RECORD_IDS),
  value: z.number().positive(),
  player,
});
export type AdventureRecord = z.infer<typeof RecordSchema>;
export const RecordsResponseSchema = z.object({
  records: z.array(RecordSchema),
});

export const UnlockSchema = z.object({
  id: z.string(),
  at: z.iso.datetime(),
  player,
  tab: AdvancementTabSchema,
  title: z.string(),
  /** How many more of theirs from that day this line stands for. */
  more: z.number().int().nonnegative(),
});
export type Unlock = z.infer<typeof UnlockSchema>;

export const UnlocksResponseSchema = z.object({
  /** All time, as are `players`, `top` and `groups`. */
  total: count,
  players: count,
  top: z.object({ player, count }).nullable(),
  groups: z.array(z.object({ tab: AdvancementTabSchema, count })),
  latest: z.array(UnlockSchema),
});
export type UnlocksResponse = z.infer<typeof UnlocksResponseSchema>;

export const ForgeSchema = z.object({
  id: z.string(),
  at: z.string(),
  player,
  item: z.string(),
  tier: count,
});
export type Forge = z.infer<typeof ForgeSchema>;
export const ShardsResponseSchema = z.object({
  upgrades: count,
  /** Attempts that failed or shattered. */
  unsuccessful: count,
  best: count,
  tiers: z.array(z.object({ tier: count, count })),
  lately: z.array(ForgeSchema),
});
export type ShardsResponse = z.infer<typeof ShardsResponseSchema>;

export const SpellsResponseSchema = z.object({
  casts: count,
  casters: count,
  spells: z.array(z.object({ spell: z.string(), casts: count })),
  busiest: z.array(z.object({ player, casts: count })),
});
export type SpellsResponse = z.infer<typeof SpellsResponseSchema>;

export const QuesterSchema = z.object({
  player,
  quests: count,
  points: count,
  daily: count,
  weekly: count,
  collections: count,
});
export type Quester = z.infer<typeof QuesterSchema>;
export const QuestsResponseSchema = z.object({ rows: z.array(QuesterSchema) });

export const DEATH_CAUSES = [
  "mobs",
  "players",
  "falling",
  "fire",
  "void",
  "drowning",
  "other",
] as const;
export type DeathCause = (typeof DEATH_CAUSES)[number];

const mobCount = z.object({ mob: z.string(), count });
export const BossSlayerSchema = z.object({
  player,
  dragon: count,
  wither: count,
  warden: count,
  elder: count,
});
export type BossSlayer = z.infer<typeof BossSlayerSchema>;
export const FightSchema = z.object({
  id: z.string(),
  at: z.string(),
  killer: player,
  victim: player,
  weapon: z.string(),
});
export type Fight = z.infer<typeof FightSchema>;

export const MobsResponseSchema = z.object({
  slain: count,
  deaths: count,
  piglins: count,
  /** Most slain, leaving zombified piglins out. */
  most: z.array(mobCount),
  deadliest: z.array(mobCount),
  bosses: z.array(BossSlayerSchema),
  causes: z.array(z.object({ cause: z.enum(DEATH_CAUSES), count })),
  weapons: z.array(z.object({ weapon: z.string(), count })),
  fights: z.array(FightSchema),
});
export type MobsResponse = z.infer<typeof MobsResponseSchema>;
