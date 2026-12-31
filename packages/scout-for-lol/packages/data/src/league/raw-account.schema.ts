import { z } from "zod";
import { LeaguePuuidSchema } from "#src/model/riot/league-account.ts";
import {
  RiotGameNameSchema,
  RiotTagLineSchema,
} from "#src/model/core/identifiers.ts";
import { PlatformRouteSchema } from "#src/model/core/routes.ts";

export const RawAccountSchema = z.strictObject({
  puuid: LeaguePuuidSchema,
  gameName: RiotGameNameSchema,
  tagLine: RiotTagLineSchema,
});

export type RawAccount = z.infer<typeof RawAccountSchema>;

/** Riot's answer to "where does this account play League": `{ region: "euw1" }`. */
export const RawAccountRegionSchema = z.object({
  puuid: LeaguePuuidSchema,
  region: z.string().toUpperCase().pipe(PlatformRouteSchema),
});
