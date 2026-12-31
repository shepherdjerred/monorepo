/**
 * Writes the committed game catalog. Run it after changing the server's kits or
 * maps: `bun src/server/next/games/generate-catalog.ts` from the package.
 */
import { buildCatalog, CATALOG_FILE } from "./catalog-source.ts";

await Bun.write(
  CATALOG_FILE,
  `${JSON.stringify(await buildCatalog(), null, 2)}\n`,
);
