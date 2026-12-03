import { createTipsSource } from "#src/components/champions/tips/files.ts";

/**
 * Where the champion and matchup pages read their tips: the data package's
 * committed `tips/generated` directory, which `astro.config.mjs` defines as
 * `CHAMPION_TIPS_DIRECTORY` as an absolute path.
 */
declare const CHAMPION_TIPS_DIRECTORY: string;

export const championTipsSource = createTipsSource(CHAMPION_TIPS_DIRECTORY);
