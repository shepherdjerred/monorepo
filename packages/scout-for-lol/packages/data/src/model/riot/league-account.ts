import { z } from "zod";
import { LeaguePuuidSchema } from "@scout-for-lol/domain/identity/league-account.ts";

export {
  type LeaguePuuid,
  LeaguePuuidSchema,
  LeagueSummonerIdSchema,
} from "@scout-for-lol/domain/identity/league-account.ts";
export type Region = z.infer<typeof RegionSchema>;
export const RegionSchema = z.enum([
  "BRAZIL",
  "EU_EAST",
  "EU_WEST",
  "KOREA",
  "LAT_NORTH",
  "LAT_SOUTH",
  "AMERICA_NORTH",
  "OCEANIA",
  "TURKEY",
  "RUSSIA",
  "JAPAN",
  "VIETNAM",
  "TAIWAN",
  "SINGAPORE",
  "PBE",
]);

const readableRegions: Record<Region, string> = {
  BRAZIL: "Brazil",
  EU_EAST: "Europe East",
  EU_WEST: "Europe West",
  KOREA: "Korea",
  LAT_NORTH: "Latin North",
  LAT_SOUTH: "Latin South",
  AMERICA_NORTH: "North America",
  OCEANIA: "Oceania",
  TURKEY: "Turkey",
  RUSSIA: "Russia",
  JAPAN: "Japan",
  VIETNAM: "Vietnam",
  TAIWAN: "Taiwan",
  SINGAPORE: "Singapore",
  PBE: "Public Beta Environment",
};

export function toReadableRegion(region: Region): string {
  return readableRegions[region];
}

// https://developer.riotgames.com/docs/summoner-name-to-riot-id-faq
// a riot ID looks like this: game_name#tag_line
const RIOT_ID_FORMAT_MESSAGE =
  "Riot ID must be in the format <game_name>#<tag_line>";

// Reject `#` (the delimiter), control characters (CR/LF/TAB/NUL/DEL/C1), and
// Unicode line/paragraph separators. Riot's live Account-V1 accounts include
// spaces in both gameName and tagLine (e.g. `ward raptors lv1#i beg`),
// combining marks (\p{M}), format characters (\p{Cf}), punctuation, and 1–2
// char lookup inputs, so Riot's API is authoritative for existence checks.
const RIOT_ID_DISALLOWED_CHARS = /[\p{Cc}\p{Zl}\p{Zp}#]/u;

function isValidRiotIdPart(value: string, maxLength: number): boolean {
  return (
    value.length > 0 &&
    value.length <= maxLength &&
    value.trim().length > 0 &&
    !RIOT_ID_DISALLOWED_CHARS.test(value)
  );
}

/**
 * A Riot ID already split into its two parts.
 *
 * Named separately from {@link RiotIdSchema} because that schema's *input* is
 * the `game_name#tag_line` string; anything that stores or transports the
 * already-parsed value (a confirmation intent payload, for example) needs the
 * object shape and would fail to re-parse the string form.
 */
export const RiotIdPartsSchema = z.object({
  game_name: z
    .string()
    .min(1)
    .max(16)
    .refine((value) => isValidRiotIdPart(value, 16), RIOT_ID_FORMAT_MESSAGE),
  tag_line: z
    .string()
    .min(1)
    .max(5)
    .refine((value) => isValidRiotIdPart(value, 5), RIOT_ID_FORMAT_MESSAGE),
});

export type RiotId = z.infer<typeof RiotIdSchema>;
export const RiotIdSchema = z
  .string()
  .trim()
  .refine((val) => {
    const parts = val.split("#");
    if (parts.length !== 2) return false;
    const [gameName, tagLine] = parts;
    return (
      gameName !== undefined &&
      tagLine !== undefined &&
      isValidRiotIdPart(gameName, 16) &&
      isValidRiotIdPart(tagLine, 5)
    );
  }, RIOT_ID_FORMAT_MESSAGE)
  .transform((val) => {
    const [gameName = "", tagLine = ""] = val.split("#");
    return { game_name: gameName, tag_line: tagLine };
  })
  .pipe(RiotIdPartsSchema);
export const LeagueAccountSchema = z.strictObject({
  puuid: LeaguePuuidSchema,
  region: RegionSchema,
});
