/**
 * Every module and directory directly under `src/` (except the `index.ts`
 * barrel and `model`, which is listed by its subdirectories) plus each
 * directory of `src/model/`. `architecture-boundaries.test.ts` asserts this
 * list equals what is on disk.
 */
export const layers = [
  "browser-assets",
  "build-identity",
  "customs",
  "data-dragon",
  "example",
  "game-facts",
  "lane-priors",
  "league",
  "meta",
  "model/arena",
  "model/dares",
  "model/competitions",
  "model/core",
  "model/matches",
  "model/operations",
  "model/permissions",
  "model/progression",
  "model/reports",
  "model/riot",
  "model/scoutql",
  "polling-config",
  "rank-resets",
  "scout-client",
  "seasons",
  "testing",
  "tips",
  "util",
];

/**
 * Everything a layer may not depend on, written as what it *may*. The barrels
 * are targets too: importing one reaches every layer at once.
 */
export function everythingExcept(...allowed: string[]): string[] {
  return [
    ...layers,
    "index",
    "model/confirmation-intent",
    "model/index",
  ].filter((layer) => !allowed.includes(layer));
}
