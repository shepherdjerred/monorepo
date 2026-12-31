/**
 * The redesigned Towns pages' two reads. The only positions are a town's
 * claimed chunks and their middle, which the LiveMap already shows; a camp's
 * chunks are not sent. A neighbour is a
 * rounded distance, and nothing says where a player is, goes or lives, or who
 * visits a town: visits are a weekly head count the game sends without names.
 */
import { z } from "zod";
import { PlayerUuidSchema } from "@shepherdjerred/storm-stats/shared/contract.ts";

export const TOWNS_API_PATH = "/api/v1/towns";
export const TOWN_API_PATH = "/api/v1/towns/:name";

export function townApiAddress(name: string): `/api/v1/towns/${string}` {
  return `/api/v1/towns/${encodeURIComponent(name)}`;
}

/** Historical towns kept from older maps are never sent. */
export const SettlementKindSchema = z.enum(["town", "camp"]);
export type SettlementKind = z.infer<typeof SettlementKindSchema>;

const CountSchema = z.number().int().nonnegative();

const PersonSchema = z.strictObject({
  uuid: PlayerUuidSchema,
  name: z.string(),
  skinHash: z.string().nullable(),
});

/** A town's claimed chunks in one world, which the LiveMap already outlines. */
export const TownLandSchema = z.strictObject({
  world: z.string(),
  chunks: z.array(z.strictObject({ x: z.int(), z: z.int() })),
});
export type TownLand = z.infer<typeof TownLandSchema>;

const SettlementSchema = z.strictObject({
  name: z.string(),
  kind: SettlementKindSchema,
  /** The world its land is in, or null without land. */
  world: z.string().nullable(),
  /** Where the LiveMap link points, in `world`; null without claimed land. */
  landMiddle: z.strictObject({ x: z.int(), z: z.int() }).nullable(),
  /** Null when the owner can't be listed. */
  owner: PersonSchema.nullable(),
  /** Everyone, whether or not they can be listed. */
  members: CountSchema,
  claims: CountSchema,
  /** Empty for a camp: that is where its owner lives. */
  land: z.array(TownLandSchema),
  /** The Pacific day it was founded, if in 2026 or later. */
  founded: z.iso.date().nullable(),
  /** How many members can be listed: the two sums below are theirs. */
  listedMembers: CountSchema,
  skillPower: CountSchema,
  /** Crystals the members hold, as on the Economy page. */
  crystals: CountSchema,
});
export type Settlement = z.infer<typeof SettlementSchema>;

/** A finished Pacific week's visitors from outside a town. */
const VisitWeekSchema = z.strictObject({
  /** Its Monday. */
  weekStart: z.iso.date(),
  /** Null when too few came for the game to say how many. */
  visitors: CountSchema.nullable(),
});

export const TownsResponseSchema = z.strictObject({
  /** Most land first. */
  towns: z.array(SettlementSchema),
  /** Creative plots by who owns them now, most plots first. */
  plotOwners: z.array(
    z.strictObject({
      owner: PersonSchema,
      plots: CountSchema,
      /** The names their plots were given; unnamed plots have none. */
      names: z.array(z.string()),
    }),
  ),
  /** The latest finished week's towns with a number; null when none has one. */
  mostVisited: z
    .strictObject({
      weekStart: z.iso.date(),
      /** Whether that is the week before this one. */
      isLastWeek: z.boolean(),
      towns: z.array(
        z.strictObject({ name: z.string(), visitors: CountSchema }),
      ),
    })
    .nullable(),
});
export type TownsResponse = z.infer<typeof TownsResponseSchema>;

const TownDetailSchema = SettlementSchema.extend({
  governorLevel: CountSchema,
  /** Crystals in the town's bank. */
  treasury: CountSchema,
  stargates: CountSchema,
  /** Market plots its members rent. */
  leases: CountSchema,
  /** Members who have played since records began, most skill power first. */
  roster: z.array(
    PersonSchema.extend({ skillPower: CountSchema, crystals: CountSchema }),
  ),
  /** Those members' levels added up, best first. */
  skills: z.array(z.strictObject({ skill: z.string(), levels: CountSchema })),
  /** The nearest in the same world, to the nearest hundred blocks. */
  neighbours: z.array(
    z.strictObject({
      name: z.string(),
      kind: SettlementKindSchema,
      blocks: CountSchema,
    }),
  ),
  /** Newest week first; null for a camp, or with no finished week counted. */
  visits: z.array(VisitWeekSchema).nullable(),
});
export type TownDetail = z.infer<typeof TownDetailSchema>;

export const TownResponseSchema = z.strictObject({
  /** Null when no town or camp on the site has this name. */
  town: TownDetailSchema.nullable(),
});
export type TownResponse = z.infer<typeof TownResponseSchema>;
