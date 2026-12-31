/**
 * Writes the committed copies of the server's definitions. Run it after
 * changing tracks or Stargate limits:
 * `bun src/server/next/perks/generate-catalog.ts` from the package.
 */
import { buildTracksCatalog, TRACKS_CATALOG_FILE } from "./tracks-source.ts";

await Bun.write(
  TRACKS_CATALOG_FILE,
  `${JSON.stringify(await buildTracksCatalog(), null, 2)}\n`,
);
