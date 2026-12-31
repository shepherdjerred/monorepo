import { z } from "zod";
import {
  DayStringSchema,
  MAX_TRACK_LEVEL,
  NonNegIntSchema,
  PlayerUuidSchema,
  SkinHashFieldSchema,
  STORM_TRACKS,
  WorldBucketSchema,
} from "@shepherdjerred/storm-stats/shared/contract.ts";

export const PERK_TRACKS_API_PATH = "/api/v1/perks/tracks";
export const PERK_USAGE_API_PATH = "/api/v1/perks/usage";
export const PERK_STARGATES_API_PATH = "/api/v1/perks/stargates";

export const PerkPlayerSchema = z.strictObject({
  uuid: PlayerUuidSchema,
  name: z.string().min(1),
  skinHash: SkinHashFieldSchema,
});
export type PerkPlayer = z.infer<typeof PerkPlayerSchema>;

const TrackLevel = z.number().int().min(0).max(MAX_TRACK_LEVEL);

export const PerkTracksResponseSchema = z.strictObject({
  /** Everyone listed with any track level, most levels first. */
  players: z.array(
    z.strictObject({
      player: PerkPlayerSchema,
      /** The track they bought first. */
      primary: z.enum(STORM_TRACKS).nullable(),
      levels: z.strictObject({
        shopkeeper: TrackLevel,
        mechanic: TrackLevel,
        spellcaster: TrackLevel,
        governor: TrackLevel,
      }),
    }),
  ),
  /** Crystals spent on tracks, less refunds. */
  spend: z.strictObject({
    /** The last 14 full days, oldest first. Empty when none was ever spent. */
    days: z.array(
      z.strictObject({ day: DayStringSchema, spent: z.number().int() }),
    ),
    /** Since 2026 began. */
    total: z.number().int(),
  }),
});
export type PerkTracksResponse = z.infer<typeof PerkTracksResponseSchema>;
export type TrackHolder = PerkTracksResponse["players"][number];

export const PerkUsageResponseSchema = z.strictObject({
  /** Player chest shops, over the last 30 days. */
  shops: z.strictObject({ trades: NonNegIntSchema, crystals: NonNegIntSchema }),
  /** Towns and camps with land. */
  land: z.strictObject({
    towns: NonNegIntSchema,
    /** Chunks claimed by those towns. */
    claimed: NonNegIntSchema,
  }),
});
export type PerkUsageResponse = z.infer<typeof PerkUsageResponseSchema>;

const NetworkName = z.string().min(1);

export const PerkStargatesResponseSchema = z.strictObject({
  /** Gates owned by listed players. */
  total: NonNegIntSchema,
  /** Trips through a gate from one world to another, over the last 7 days. */
  trips: z.array(
    z.strictObject({
      from: WorldBucketSchema,
      to: WorldBucketSchema,
      trips: NonNegIntSchema,
    }),
  ),
  /** Everyone listed with Mechanic or a gate, and how many gates they own. */
  builders: z.array(
    z.strictObject({
      player: PerkPlayerSchema,
      level: TrackLevel,
      gates: NonNegIntSchema,
    }),
  ),
  /**
   * The newest gate in each network, newest first. A network is left out when
   * its newest gate's builder isn't listed.
   */
  newest: z.array(
    z.strictObject({
      network: NetworkName,
      builder: PerkPlayerSchema,
      builtAt: z.iso.datetime({ offset: true }),
    }),
  ),
  /** Networks whose owner is listed, most gates first. */
  networks: z.array(
    z.strictObject({
      name: NetworkName,
      owner: PerkPlayerSchema,
      town: z.string().nullable(),
      gates: NonNegIntSchema,
    }),
  ),
});
export type PerkStargatesResponse = z.infer<typeof PerkStargatesResponseSchema>;
