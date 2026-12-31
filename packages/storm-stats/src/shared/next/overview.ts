/**
 * The redesigned Overview's reads, one per panel so one failing leaves the
 * others. Only named people who have played since records began are listed.
 */
import { z } from "zod";
import {
  GameModeSchema,
  PlayerUuidSchema,
  STORM_TRACKS,
  WorldBucketSchema,
} from "@shepherdjerred/storm-stats/shared/contract.ts";

/** An arena's section of the Games page; an arena without one gets the page. */
export function arenaHref(arena: string): string {
  return ["colosseum", "settlement", "rustworks"].includes(arena)
    ? `/games#${arena}`
    : "/games";
}

export const OVERVIEW_NOW_API_PATH = "/api/v1/overview/now";
export const OVERVIEW_WEEK_API_PATH = "/api/v1/overview/week";
export const OVERVIEW_EVENT_API_PATH = "/api/v1/overview/event";
export const OVERVIEW_SPOTLIGHT_API_PATH = "/api/v1/overview/spotlight";
export const OVERVIEW_FIRSTS_API_PATH = "/api/v1/overview/firsts";
export const OVERVIEW_LEADERS_API_PATH = "/api/v1/overview/leaders";
export const OVERVIEW_LATELY_API_PATH = "/api/v1/overview/lately";

const CountSchema = z.number().int().nonnegative();
const DaySchema = z.iso.date();

export const OverviewPlayerSchema = z.strictObject({
  uuid: PlayerUuidSchema,
  name: z.string(),
  skinHash: z.string().nullable(),
});
export type OverviewPlayer = z.infer<typeof OverviewPlayerSchema>;

export const OverviewNowResponseSchema = z.strictObject({
  /** Null while the server hasn't reported lately, so nobody knows. */
  online: z
    .array(
      OverviewPlayerSchema.extend({
        world: WorldBucketSchema,
        mode: GameModeSchema,
        away: z.boolean(),
        pingMs: CountSchema.nullable(),
        /** How long they have been on. */
        minutes: CountSchema,
      }),
    )
    .nullable(),
  maxPlayers: CountSchema,
  status: z.enum(["smooth", "slow", "struggling"]).nullable(),
  peak: z.strictObject({ players: CountSchema, day: DaySchema }).nullable(),
  /** People who have played since `recordsBegan`, named or not. */
  players: CountSchema,
  recordsBegan: DaySchema,
});
export type OverviewNowResponse = z.infer<typeof OverviewNowResponseSchema>;

/** The last seven full Pacific days. */
export const OverviewWeekResponseSchema = z.strictObject({
  players: CountSchema,
  newPlayers: CountSchema,
  hours: CountSchema,
});
export type OverviewWeekResponse = z.infer<typeof OverviewWeekResponseSchema>;

export const OverviewEventResponseSchema = z.strictObject({
  events: z.array(
    z.strictObject({
      id: z.string(),
      title: z.string(),
      lastDay: DaySchema,
      activities: z.array(
        z.strictObject({
          id: z.string(),
          name: z.string(),
          kind: z.string(),
          total: CountSchema,
          target: CountSchema,
          participants: CountSchema,
          leaders: z.array(OverviewPlayerSchema.extend({ value: CountSchema })),
        }),
      ),
    }),
  ),
  next: z
    .strictObject({
      title: z.string(),
      firstDay: DaySchema,
      lastDay: DaySchema,
    })
    .nullable(),
});
export type OverviewEventResponse = z.infer<typeof OverviewEventResponseSchema>;

export const OverviewSpotlightResponseSchema = z.strictObject({
  /** The tracks most players have started. */
  perks: z.array(
    z.strictObject({
      track: z.enum(STORM_TRACKS),
      players: CountSchema,
      topLevel: CountSchema,
    }),
  ),
  /** The towns with the most land. */
  towns: z.array(
    z.strictObject({
      name: z.string(),
      claims: CountSchema,
      members: CountSchema,
      owner: OverviewPlayerSchema.nullable(),
    }),
  ),
  /** Crystals in the last seven full days, or null when nothing moved. */
  economy: z
    .strictObject({
      earned: CountSchema,
      spent: CountSchema,
      fromEvents: CountSchema,
      fromQuests: CountSchema,
    })
    .nullable(),
});
export type OverviewSpotlightResponse = z.infer<
  typeof OverviewSpotlightResponseSchema
>;

export const OverviewFirstsResponseSchema = z.strictObject({
  firsts: z.array(
    z.discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("shard"),
        tier: CountSchema,
        day: DaySchema,
        player: OverviewPlayerSchema,
      }),
      z.strictObject({
        kind: z.literal("arena"),
        arena: z.string(),
        day: DaySchema,
        /** Teammates besides `player`. */
        others: CountSchema,
        player: OverviewPlayerSchema,
      }),
    ]),
  ),
  /** The Storm Shard tier nobody has reached, once any has been forged. */
  openTier: CountSchema.nullable(),
});
export type OverviewFirstsResponse = z.infer<
  typeof OverviewFirstsResponseSchema
>;

const RankedSchema = z.array(
  OverviewPlayerSchema.extend({ value: CountSchema }),
);

export const OverviewLeadersResponseSchema = z.strictObject({
  /** Hours played. */
  playtime: RankedSchema,
  /** All time, from the game's own files. */
  advancements: RankedSchema,
  mobs: RankedSchema,
});
export type OverviewLeadersResponse = z.infer<
  typeof OverviewLeadersResponseSchema
>;

const LatelySchema = {
  id: z.string(),
  day: DaySchema,
  player: OverviewPlayerSchema,
};

export const OverviewLatelyResponseSchema = z.strictObject({
  /** Newest first. Nothing here says where anyone is or went. */
  items: z.array(
    z.discriminatedUnion("kind", [
      z.strictObject({
        ...LatelySchema,
        kind: z.literal("shard"),
        material: z.string(),
        tier: CountSchema,
      }),
      z.strictObject({
        ...LatelySchema,
        kind: z.literal("arena"),
        arena: z.string(),
        others: CountSchema,
      }),
      z.strictObject({
        ...LatelySchema,
        kind: z.literal("founded"),
        name: z.string(),
        home: z.enum(["town", "camp"]),
      }),
      z.strictObject({
        ...LatelySchema,
        kind: z.literal("advancement"),
        title: z.string(),
      }),
    ]),
  ),
});
export type OverviewLatelyResponse = z.infer<
  typeof OverviewLatelyResponseSchema
>;
