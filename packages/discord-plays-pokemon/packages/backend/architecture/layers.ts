/**
 * Every directory and module directly under `src/`, except `index` and tests.
 * `architecture-boundaries.test.ts` asserts that this list equals what is on
 * disk, so a new one fails the suite until it is named here, and naming it
 * makes every allow-list below forbid it.
 */
export const layers = [
  "config",
  "discord",
  "emulator",
  "game",
  "goal",
  "lifecycle",
  "logger",
  "observability",
  "stream",
  "util",
  "webserver",
];

/** Everything a layer may not import, written as what it may. */
export function everythingExcept(...allowed: string[]): string[] {
  return layers.filter((layer) => !allowed.includes(layer));
}
