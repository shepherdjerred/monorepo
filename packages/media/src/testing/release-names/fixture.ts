import { z } from "zod";

/**
 * Real release names for popular titles, with the answers a live Radarr or
 * Sonarr gave through `/api/v3/parse`. Each name is
 * `[name, where it was listed, quality ID, episodes]`; a film has no episodes.
 */
const TitleSchema = z.strictObject({
  kind: z.enum(["movie", "tv", "anime", "anime-movie"]),
  title: z.string(),
  aliases: z.array(z.string()),
  year: z.number().int().nullable(),
  names: z.array(
    z.tuple([z.string(), z.string(), z.number().int(), z.string().nullable()]),
  ),
});
export type ReleaseNameTitle = z.infer<typeof TitleSchema>;

export const ReleaseNamesSchema = z.strictObject({
  capturedAt: z.iso.date(),
  /** Names Media may at most fail to read, per kind and field. Lower these when it improves. */
  refusals: z.record(z.string(), z.number().int().nonnegative()),
  /** Names Media reads differently on purpose: "field|name" and why it is right. */
  reviewed: z.record(z.string(), z.string()),
  titles: z.array(TitleSchema),
});
