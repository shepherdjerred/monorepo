/**
 * Every directory directly under `src/`. `architecture-boundaries.test.ts` asserts this list
 * equals the directories on disk, so a new directory fails the suite until it is named here;
 * naming it covers every rule below.
 */
export const layers = [
  "alerts",
  "analytics",
  "coach",
  "dares",
  "config",
  "configuration",
  "consumer",
  "customs",
  "database",
  "discord",
  "durable",
  "evidence",
  "explore",
  "explore-match",
  "http",
  "league",
  "lib",
  "live-roster",
  "meta",
  "metrics",
  "observability",
  "operations",
  "progression",
  "report-lake",
  "report-store",
  "reports",
  "runtime",
  "scout-client",
  "showcase",
  "storage",
  "support",
  "temporal",
  "testing",
  "tips",
  "trpc",
  "utils",
  "voice",
  "voice-assistant",
];

/**
 * Everything a layer may not depend on, written as what it *may*.
 *
 * Spelling the allowance rather than the prohibition is what keeps these rules
 * closed-world: a directory added to `layers` is forbidden by every rule that
 * does not name it, instead of being quietly uncovered.
 *
 * It cannot tell a test from product code. A layer allowed only for tests is
 * also listed in `test-only.ts`, which refuses it to product code.
 */
export function everythingExcept(...allowed: string[]): string[] {
  return layers.filter(
    (layer) => layer !== "testing" && !allowed.includes(layer),
  );
}
