/**
 * Every directory and module directly under `src/`, except tests and
 * `generated/`. `architecture-boundaries.test.ts` asserts that this list equals
 * what is on disk, so a new one fails the suite until it is named here, and
 * naming it makes every boundary forbid it.
 */
export const layers = [
  "activities",
  "client",
  "config",
  "event-bridge",
  "lib",
  "observability",
  "schedules",
  "shared",
  "worker",
  "worker-config",
  "worker-factory",
  "workflow-worker-aot",
  "workflows",
];

/** Everything a layer may not import, written as what it may. */
export function everythingExcept(...allowed: string[]): string[] {
  return layers.filter((layer) => !allowed.includes(layer));
}
