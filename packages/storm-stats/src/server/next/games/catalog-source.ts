/**
 * Reads the game server's own files for the names the Games page shows. The
 * result is committed (`shared/next/games/catalog.json`) because the Stats
 * image doesn't carry `the-storm`.
 */
import { z } from "zod";
import {
  GameCatalogSchema,
  type GameCatalog,
} from "@shepherdjerred/storm-stats/shared/next/games/catalog-schema.ts";

export const SERVER_FILES = new URL(
  "../../../../../the-storm/server/owned/plugins/TheStorm/",
  import.meta.url,
);
export const CATALOG_FILE = new URL(
  "../../../shared/next/games/catalog.json",
  import.meta.url,
);

const KitsFileSchema = z.object({
  kits: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z][a-z0-9_]*$/u),
        name: z.string().min(1),
        category: z.enum(["CLASSIC", "RANGED", "TACTICAL"]),
      }),
    )
    .min(1),
});

const MapFileSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]*$/u),
  name: z.string().min(1),
});

export function parseKits(yaml: string): GameCatalog["kits"] {
  return KitsFileSchema.parse(Bun.YAML.parse(yaml)).kits.map(
    ({ id, name, category }) => ({ id, name, category }),
  );
}

export function parseMap(
  directory: string,
  yaml: string,
): GameCatalog["maps"][number] {
  const { id, name } = MapFileSchema.parse(Bun.YAML.parse(yaml));
  if (id !== directory) {
    throw new Error(`Map "${id}" is in the folder "${directory}"`);
  }
  return { id, name };
}

export async function buildCatalog(): Promise<GameCatalog> {
  const maps = new URL("snd/maps/", SERVER_FILES);
  const files = await Array.fromAsync(
    new Bun.Glob("*/map.yml").scan({ cwd: Bun.fileURLToPath(maps) }),
  );
  return GameCatalogSchema.parse({
    kits: parseKits(
      await Bun.file(new URL("snd/kits.yml", SERVER_FILES)).text(),
    ),
    maps: await Promise.all(
      files
        .toSorted((a, b) => a.localeCompare(b))
        .map(async (file) =>
          parseMap(
            file.slice(0, file.indexOf("/")),
            await Bun.file(new URL(file, maps)).text(),
          ),
        ),
    ),
  });
}
