import type { AllowlistEntry } from "./rules.ts";

/**
 * Hosted workspaces in `CAPABILITY_MATRIX` whose runtime process is not a
 * first-party TypeScript/Bun service (Rust binaries, PHP-FPM, JVM plugins,
 * or static client bundles served by another runtime).
 *
 * Stale entries fail CI if a workspace is removed or reclassified out of
 * hosted workloads.
 */
export const NON_TS_BUN_HOSTED_SERVICES: ReadonlyMap<string, string> = new Map([
  [
    "packages/charts",
    "Rust HTTP server (Cargo.toml); TS files are browser client assets only",
  ],
  [
    "packages/ci-cache",
    "Rust HTTP server (Cargo.toml); TS files are browser client assets only",
  ],
  [
    "packages/glitter-boys-launcher",
    "Rust HTTP server (Cargo.toml); TS files are browser client assets only",
  ],
  ["packages/llm-gateway", "Rust HTTP server (Cargo.toml)"],
  [
    "packages/storm-forum",
    "PHP-FPM Flarum runtime; TS files are CLI, Temporal activities, and browser bundles",
  ],
  [
    "packages/storm-livemap",
    "Static Vite SPA bundle (Dockerfile FROM scratch) served from the Minecraft pod",
  ],
  [
    "packages/the-storm",
    "JVM Paper Minecraft plugins; TS files are build and ops scripts",
  ],
]);

// ---------------------------------------------------------------------------
// Gate 9 (Baselines): Health/readiness probes (`/healthz` + `/readyz`)
// ---------------------------------------------------------------------------
export const BASELINES_HEALTH_PROBES_ALLOWLIST: readonly AllowlistEntry[] = [
  {
    id: "packages/arcade/packages/backend",
    reason: "Exposes /health only; missing /healthz and /readyz",
    owner: "arcade",
    removalCondition:
      "Add /healthz and /readyz probe routes to packages/arcade/packages/backend",
  },
  {
    id: "packages/media",
    reason: "Exposes /health and /readyz; missing /healthz",
    owner: "media",
    removalCondition: "Add /healthz liveness probe route to packages/media",
  },
  {
    id: "packages/scout-for-lol/packages/backend",
    reason: "Exposes /livez and /healthz; missing /readyz",
    owner: "scout",
    removalCondition:
      "Add /readyz readiness probe route to packages/scout-for-lol/packages/backend",
  },
  {
    id: "packages/storm-account",
    reason: "Exposes /healthz only; missing /readyz",
    owner: "storm",
    removalCondition:
      "Add /readyz readiness probe route to packages/storm-account",
  },
  {
    id: "packages/storm-brain",
    reason: "Exposes /readyz only; missing /healthz",
    owner: "storm",
    removalCondition:
      "Add /healthz liveness probe route to packages/storm-brain",
  },
  {
    id: "packages/woodpecker-config-extension",
    reason: "Exposes /healthz only; missing /readyz",
    owner: "homelab",
    removalCondition:
      "Add /readyz readiness probe route to packages/woodpecker-config-extension",
  },
];

// ---------------------------------------------------------------------------
// Gate 9 (Baselines): Graceful shutdown (`SIGTERM` + `SIGINT`)
// ---------------------------------------------------------------------------
export const BASELINES_GRACEFUL_SHUTDOWN_ALLOWLIST: readonly AllowlistEntry[] =
  [];

// ---------------------------------------------------------------------------
// Gate 9 (Baselines): Prisma migrations (`@shepherdjerred/prisma-migrator`)
// ---------------------------------------------------------------------------
export const BASELINES_PRISMA_MIGRATOR_ALLOWLIST: readonly AllowlistEntry[] = [
  {
    id: "packages/discord-plays-mario-kart/packages/backend",
    reason:
      "SQLite Prisma schema (provider = sqlite); @shepherdjerred/prisma-migrator currently targets PostgreSQL",
    owner: "arcade",
    removalCondition:
      "Adopt @shepherdjerred/prisma-migrator if migrated to PostgreSQL or if SQLite support is added",
  },
  {
    id: "packages/scout-for-lol/packages/backend",
    reason:
      "PostgreSQL Prisma service currently runs `prisma migrate deploy` in Dockerfile CMD",
    owner: "scout",
    removalCondition:
      "Migrate packages/scout-for-lol/packages/backend to @shepherdjerred/prisma-migrator",
  },
  {
    id: "packages/starlight-karma-bot",
    reason:
      "SQLite Prisma schema (provider = sqlite) running `prisma migrate deploy` in src/db/migrate.ts",
    owner: "starlight-karma-bot",
    removalCondition:
      "Adopt @shepherdjerred/prisma-migrator if migrated to PostgreSQL or if SQLite support is added",
  },
  {
    id: "packages/support",
    reason:
      "PostgreSQL Prisma service currently runs `prisma migrate deploy` via package script",
    owner: "support",
    removalCondition:
      "Migrate packages/support to @shepherdjerred/prisma-migrator",
  },
];
