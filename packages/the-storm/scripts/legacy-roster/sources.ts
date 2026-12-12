import path from "node:path";
import { z } from "zod";
import type { ForumIdentity, RequiredPlayer } from "./roster.ts";

/** Repository files the roster is generated from and checked against. */
const STORM = path.resolve(import.meta.dir, "../..");
const PACKAGES = path.resolve(STORM, "..");

export const PATHS = {
  catalog: path.join(PACKAGES, "ts-mc-docs/archive/catalog.json"),
  published: path.join(PACKAGES, "ts-mc-docs/archive/published.json"),
  forum: path.join(PACKAGES, "storm-forum/config/avatar-recovery.json"),
  output: path.join(
    STORM,
    "plugin/modules/returning/src/main/resources/legacy-players.csv",
  ),
  homes: path.join(
    STORM,
    "plugin/modules/essentials/src/main/resources/historical-homes.csv",
  ),
  shops: path.join(
    STORM,
    "plugin/modules/shops/src/main/resources/historical-shops.csv",
  ),
  creative: path.join(STORM, "server/owned/plugins/TheStorm/creative.yml"),
  heritage: path.join(STORM, "server/owned/plugins/TheStorm/heritage.yml"),
  parcels: path.join(STORM, "server/owned/plugins/TheStorm/parcels.yml"),
};

/** The repository-relative form of a path, for messages and provenance. */
export function repoPath(file: string): string {
  return path.relative(path.resolve(PACKAGES, ".."), file);
}

const CatalogSchema = z.looseObject({
  release: z.string().min(1),
  worlds: z.array(
    z.looseObject({ id: z.string().min(1), date: z.string().min(4) }),
  ),
});

const PublishedSchema = z.looseObject({
  release: z.string().min(1),
  worlds: z.record(
    z.string(),
    z.looseObject({
      sha256: z.string().regex(/^[\da-f]{64}$/u),
      bytes: z.number().int().positive(),
      download: z.url(),
    }),
  ),
});

export type PublishedWorld = {
  id: string;
  date: string;
  sha256: string;
  bytes: number;
  download: string;
};

/** Every world `catalog.json` lists, with its published ZIP; the two files must agree. */
export async function publishedWorlds(): Promise<{
  release: string;
  worlds: PublishedWorld[];
}> {
  const catalog = CatalogSchema.parse(await Bun.file(PATHS.catalog).json());
  const published = PublishedSchema.parse(
    await Bun.file(PATHS.published).json(),
  );
  if (catalog.release !== published.release) {
    throw new Error(
      `catalog release ${catalog.release} differs from published ${published.release}`,
    );
  }
  const catalogIds = catalog.worlds.map((world) => world.id).toSorted();
  const publishedIds = Object.keys(published.worlds).toSorted();
  if (catalogIds.join(",") !== publishedIds.join(",")) {
    throw new Error(
      `catalog worlds ${catalogIds.join(",")} differ from published ${publishedIds.join(",")}`,
    );
  }
  return {
    release: catalog.release,
    worlds: catalog.worlds.map((world) => {
      const download = published.worlds[world.id];
      if (download === undefined) {
        throw new Error(`${world.id} is not published`);
      }
      return {
        id: world.id,
        date: world.date,
        sha256: download.sha256,
        bytes: download.bytes,
        download: download.download,
      };
    }),
  };
}

const ForumSchema = z.array(
  z.looseObject({
    originalId: z.number().int().positive(),
    historicalName: z.string().min(1),
    provenance: z.looseObject({
      uuid: z
        .string()
        .regex(/^[\da-f]{32}$/u)
        .optional(),
    }),
  }),
);

function dashed(hex: string): string {
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Old forum names and, where the recovery evidence has one, their Minecraft account. */
export async function forumIdentities(): Promise<ForumIdentity[]> {
  return ForumSchema.parse(await Bun.file(PATHS.forum).json()).map((entry) => ({
    forumId: entry.originalId,
    forumName: entry.historicalName,
    uuid:
      entry.provenance.uuid === undefined
        ? undefined
        : dashed(entry.provenance.uuid),
  }));
}

function csvRows(text: string): string[][] {
  return text
    .split("\n")
    .filter((line) => line.length > 0 && !line.startsWith("#"))
    .map((line) => line.split(","));
}

function column(
  rows: readonly string[][],
  index: number,
  file: string,
): string[] {
  return rows.map((row, line) => {
    const value = row[index];
    if (value === undefined || value.length === 0) {
      throw new Error(
        `${repoPath(file)} row ${String(line + 1)} has no column ${String(index + 1)}`,
      );
    }
    return value;
  });
}

const CreativeSchema = z.looseObject({
  plots: z.array(z.looseObject({ owner: z.string().optional() })),
});

const HeritageSchema = z.looseObject({
  sites: z.array(
    z.looseObject({
      editors: z.array(z.looseObject({ player: z.string() })),
    }),
  ),
});

const ParcelsSchema = z.looseObject({
  parcels: z.array(z.looseObject({ owners: z.array(z.string()) })),
});

function tagged(file: string, uuids: readonly string[]): RequiredPlayer[] {
  return uuids.map((uuid) => ({ uuid, source: repoPath(file) }));
}

async function yaml(file: string): Promise<unknown> {
  return Bun.YAML.parse(await Bun.file(file).text());
}

/** Every player UUID the repository's recovered legacy data names. */
export async function requiredPlayers(): Promise<RequiredPlayer[]> {
  const homes = column(
    csvRows(await Bun.file(PATHS.homes).text()),
    0,
    PATHS.homes,
  );
  const shops = column(
    csvRows(await Bun.file(PATHS.shops).text()),
    8,
    PATHS.shops,
  );
  const creative = CreativeSchema.parse(await yaml(PATHS.creative))
    .plots.map((plot) => plot.owner ?? "")
    .filter((owner) => owner.length > 0);
  const heritage = HeritageSchema.parse(
    await yaml(PATHS.heritage),
  ).sites.flatMap((site) => site.editors.map((editor) => editor.player));
  const parcels = ParcelsSchema.parse(
    await yaml(PATHS.parcels),
  ).parcels.flatMap((parcel) => parcel.owners);
  return [
    ...tagged(PATHS.homes, homes),
    ...tagged(PATHS.shops, shops),
    ...tagged(PATHS.creative, creative),
    ...tagged(PATHS.heritage, heritage),
    ...tagged(PATHS.parcels, parcels),
  ];
}
