import { z } from "zod";
import {
  MAX_TRACK_LEVEL,
  STORM_TRACKS,
} from "@shepherdjerred/storm-stats/shared/contract.ts";

const Count = z.number().int().nonnegative();
const PerLevel = z.array(Count).length(MAX_TRACK_LEVEL);

/** What the server's own files say about tracks and the limits they raise. */
export const TracksCatalogSchema = z.strictObject({
  numerals: z.array(z.string().min(1)).length(MAX_TRACK_LEVEL),
  tracks: z
    .array(
      z.strictObject({
        id: z.enum(STORM_TRACKS),
        name: z.string().min(1),
        summary: z.string().min(1),
        levels: z
          .array(
            z.strictObject({
              title: z.string().min(1),
              /** In crystals, for the first track a player starts. */
              price: Count,
              unlocks: z.array(z.string().min(1)).min(1),
            }),
          )
          .length(MAX_TRACK_LEVEL),
      }),
    )
    .length(STORM_TRACKS.length),
  /** Stargates a player may own at Mechanic I to V. */
  stargateLimits: PerLevel,
});
export type TracksCatalog = z.infer<typeof TracksCatalogSchema>;
export type TrackDefinition = TracksCatalog["tracks"][number];
