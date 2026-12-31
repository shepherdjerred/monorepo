/**
 * Writes the committed copies of the server's definitions. Run it after
 * changing tracks, skills, perks or Stargate limits:
 * `bun src/server/next/perks/generate-catalog.ts` from the package.
 */
import { buildSkillsCatalog, SKILLS_CATALOG_FILE } from "./skills-source.ts";
import { buildTracksCatalog, TRACKS_CATALOG_FILE } from "./tracks-source.ts";

for (const [file, catalog] of [
  [TRACKS_CATALOG_FILE, await buildTracksCatalog()],
  [SKILLS_CATALOG_FILE, await buildSkillsCatalog()],
] as const) {
  await Bun.write(file, `${JSON.stringify(catalog, null, 2)}\n`);
}
