/**
 * Writes the committed copies of the server's game files. Run it after changing
 * the server's kits, maps or arenas:
 * `bun src/server/next/games/generate-catalog.ts` from the package.
 */
import { ARENAS_FILE, buildArenaCatalog } from "./arena-source.ts";
import { buildCatalog, CATALOG_FILE } from "./catalog-source.ts";

const written = [
  [CATALOG_FILE, await buildCatalog()],
  [ARENAS_FILE, await buildArenaCatalog()],
] as const;
for (const [file, data] of written) {
  await Bun.write(file, `${JSON.stringify(data, null, 2)}\n`);
}
