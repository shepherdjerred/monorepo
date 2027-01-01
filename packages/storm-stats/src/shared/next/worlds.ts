/** The reads of the Worlds pages. */
import { z } from "zod";

/** Worlds with a page. The games' own worlds are on /games. */
export const WORLD_IDS = [
  "frontier",
  "world",
  "map2",
  "skylands",
  "world_nether",
  "world_the_end",
  "creative",
] as const;
export type WorldId = (typeof WORLD_IDS)[number];
export const WorldIdSchema = z.enum(WORLD_IDS);

/** The same address the site's pages are at, under the API. */
export const WORLDS_API_PATH = "/api/v1/worlds";

export function worldApiPath(id: WorldId): `/api/v1/${string}` {
  return `${WORLDS_API_PATH}/${id}`;
}

/*
 * A world's figures for a window of time are sent only when at least
 * `MIN_PEOPLE_FOR_PLACES` different players were in it then, and a route only
 * when that many took it. No total includes a world or a route left out.
 */

/** The game sends this many plots, the best rated. */
export const PLOTS_SENT = 200;

const Count = z.int().nonnegative();
const Day = z.iso.date();
/** Pacific dates, both counted. Null before any whole day has been recorded. */
const DaysSchema = z.strictObject({ from: Day, to: Day }).nullable();
export type Days = z.infer<typeof DaysSchema>;

const WorldTripsSchema = z.strictObject({ world: WorldIdSchema, trips: Count });

export const WorldsResponseSchema = z.strictObject({
  month: DaysSchema,
  week: DaysSchema,
  /** A null figure is left out: too few players were there in that time. */
  worlds: z.array(
    z.strictObject({
      id: WorldIdSchema,
      activeMs: Count.nullable(),
      /** Also null when no route into the world has enough players. */
      tripsIn: Count.nullable(),
      deaths: Count.nullable(),
    }),
  ),
  /** The week's trips on routes that enough players took. */
  travel: z
    .strictObject({
      trips: Count,
      travellers: Count,
      stargate: Count,
      routes: z.array(
        z.strictObject({
          from: WorldIdSchema,
          to: WorldIdSchema,
          trips: Count,
        }),
      ),
      /** How they got there: a command or way the game names, or a cause. */
      ways: z.array(z.strictObject({ way: z.string(), trips: Count })),
      daily: z.array(z.strictObject({ day: Day, trips: Count })),
    })
    .nullable(),
  /** The week's refusals in protected land, over the whole server. */
  blocked: z.array(z.strictObject({ action: z.string(), count: Count })),
});
export type WorldsResponse = z.infer<typeof WorldsResponseSchema>;

const WeekSchema = z.strictObject({
  /** Null when no route that way has enough players. */
  tripsIn: Count.nullable(),
  tripsOut: Count.nullable(),
  arrivals: z.array(WorldTripsSchema),
  departures: z.array(WorldTripsSchema),
  deaths: Count,
  /** `id` is a mob or a cause of damage, and empty for another player. */
  causes: z.array(
    z.strictObject({
      kind: z.enum(["mob", "environment", "player"]),
      id: z.string(),
      deaths: Count,
    }),
  ),
  mobs: z.array(z.strictObject({ mob: z.string(), kills: Count })),
  teleports: z.array(z.strictObject({ biome: z.string(), count: Count })),
  givers: z.array(z.strictObject({ id: z.string(), count: Count })),
  towers: z.array(z.strictObject({ tower: z.string(), flights: Count })),
  blocks: z.strictObject({ placed: Count, broken: Count }).nullable(),
  dragons: z.strictObject({ started: Count, won: Count }).nullable(),
  visits: Count.nullable(),
});
export type WorldWeek = z.infer<typeof WeekSchema>;

export const WorldResponseSchema = z.strictObject({
  id: WorldIdSchema,
  days: z.strictObject({ month: DaysSchema, week: DaysSchema }),
  /** Null when too few players were there in the month. */
  month: z.strictObject({ activeMs: Count, players: Count }).nullable(),
  /** Null when too few players were there in the week. */
  week: WeekSchema.nullable(),
  /** Places, not people, so they are shown however few players there are. */
  places: z.strictObject({
    towns: z.array(z.strictObject({ name: z.string(), claims: Count })),
    camps: Count,
    /** Towns and camps by how far their home is from spawn. */
    distances: z.array(
      z.strictObject({ from: Count, to: Count.nullable(), places: Count }),
    ),
    newCamps: z.array(z.strictObject({ day: Day, camps: Count })),
    /** Every plot, and the listed players who built them. No plot names. */
    plots: z.strictObject({
      total: Count,
      builders: z.array(z.strictObject({ name: z.string(), plots: Count })),
    }),
    /** Whether the game has sent as many plots as it ever sends. */
    plotsCapped: z.boolean(),
  }),
});
export type WorldResponse = z.infer<typeof WorldResponseSchema>;
