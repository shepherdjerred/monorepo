/**
 * Reads the game server's own files for what tracks cost and unlock. The result
 * is committed (`shared/next/perks/tracks-catalog.json`) because the Stats
 * image doesn't carry `the-storm`.
 */
import { z } from "zod";
import {
  TracksCatalogSchema,
  type TracksCatalog,
} from "@shepherdjerred/storm-stats/shared/next/perks/tracks-catalog-schema.ts";

export const THE_STORM = new URL("../../../../../the-storm/", import.meta.url);
export const TRACKS_CATALOG_FILE = new URL(
  "../../../shared/next/perks/tracks-catalog.json",
  import.meta.url,
);
const SERVER = "server/owned/plugins/TheStorm/";

export const TRACKS_SOURCES = {
  tracks: `${SERVER}tracks.yml`,
  stargates: `${SERVER}stargates.yml`,
  copy: "plugin/modules/tracks/src/main/resources/copy/tracks.yml",
} as const;

const Count = z.number().int().nonnegative();

const TracksFileSchema = z.object({
  pricing: z.object({ baseCosts: z.array(Count) }),
  tracks: z.record(
    z.string(),
    z.object({
      displayName: z.string(),
      summary: z.string(),
      levels: z.array(
        z.object({ title: z.string(), unlocks: z.array(z.string()) }),
      ),
    }),
  ),
});
const StargatesFileSchema = z.object({
  limits: z.object({ byMechanicLevel: z.array(Count) }),
});
const CopyFileSchema = z.object({
  format: z.object({ numerals: z.array(z.string()) }),
});

export function parseTracksCatalog(files: {
  readonly tracks: string;
  readonly stargates: string;
  readonly copy: string;
}): TracksCatalog {
  const { pricing, tracks } = TracksFileSchema.parse(
    Bun.YAML.parse(files.tracks),
  );
  return TracksCatalogSchema.parse({
    numerals: CopyFileSchema.parse(Bun.YAML.parse(files.copy)).format.numerals,
    tracks: Object.entries(tracks).map(([id, track]) => ({
      id,
      name: track.displayName,
      summary: track.summary,
      levels: track.levels.map(({ title, unlocks }, index) => ({
        title,
        price: pricing.baseCosts[index],
        unlocks,
      })),
    })),
    stargateLimits: StargatesFileSchema.parse(Bun.YAML.parse(files.stargates))
      .limits.byMechanicLevel,
  });
}

const read = (file: string) => Bun.file(new URL(file, THE_STORM)).text();

export async function buildTracksCatalog(): Promise<TracksCatalog> {
  const [tracks, stargates, copy] = await Promise.all([
    read(TRACKS_SOURCES.tracks),
    read(TRACKS_SOURCES.stargates),
    read(TRACKS_SOURCES.copy),
  ]);
  return parseTracksCatalog({ tracks, stargates, copy });
}
