/**
 * Every directory under `src/` that holds a module, with `html/` listed by its
 * subdirectories, plus the top-level `browser.ts`.
 * `architecture-boundaries.test.ts` asserts that this list equals what is on
 * disk, so naming a new directory here makes every rule forbid it.
 */
export const layers = [
  "assets",
  "browser",
  "game-images",
  "html/arena",
  "html/champion",
  "html/charts",
  "html/classic",
  "html/lane",
  "html/loading-screen",
  "html/ranked-badge",
  "html/ranked-banner",
  "html/ranked-square",
  "html/shared",
  "html/snapshot",
  "testing",
];

/**
 * Every module directly in `src/html/`. The same test asserts that this list
 * equals the files on disk.
 */
export const htmlModules = [
  "discord-screenshot",
  "echarts-image",
  "index",
  "render-worker",
  "render-worker-client",
  "render-worker-protocol",
  "report",
  "svg-to-png",
  "team",
].map((name) => `html/${name}`);

/**
 * Everything a layer may not depend on, written as what it *may*. The package
 * barrel is a target too: importing it reaches every layer at once.
 */
export function everythingExcept(...allowed: string[]): string[] {
  return [...layers, ...htmlModules, "index"].filter(
    (layer) => !allowed.includes(layer),
  );
}
