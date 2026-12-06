/**
 * Registry for `toolkit screenshot` — a runtime-local table on purpose (same
 * rationale as `lib/deployed/catalog.ts`): which packages have a
 * screenshot-able dev server, and how to boot each one.
 *
 * Deliberately excluded, not silently guessed at:
 * - `astro-opengraph-images` has no `dev` script (build-time codegen only).
 * - `tasks-for-obsidian` (native SwiftUI) needs a simulator/device, not
 *   a browser.
 */
import type { PackageEntry } from "./types.ts";

export const PACKAGES: PackageEntry[] = [
  {
    alias: "glitter-boys",
    cwd: "packages/glitter-boys",
    devCommand: ["bun", "run", "dev"],
    buildCommand: ["bun", "run", "build"],
    previewCommand: ["bun", "run", "preview"],
    devRunner: "astro",
    expectedPort: 4321,
    defaultRoute: "/",
  },
  {
    alias: "sjer-red",
    cwd: "packages/sjer.red",
    devCommand: ["bun", "run", "dev"],
    buildCommand: ["bun", "run", "build"],
    previewCommand: ["bun", "run", "preview"],
    devRunner: "astro",
    expectedPort: 4321,
    defaultRoute: "/",
  },
  {
    alias: "stocks-sjer-red",
    cwd: "packages/stocks-sjer-red",
    devCommand: ["bun", "run", "dev"],
    buildCommand: ["bun", "run", "build"],
    previewCommand: ["bun", "run", "preview"],
    devRunner: "astro",
    expectedPort: 4321,
    defaultRoute: "/",
  },
  {
    alias: "cooklang-rich-preview",
    cwd: "packages/cooklang-rich-preview",
    devCommand: ["bun", "run", "dev"],
    buildCommand: ["bun", "run", "build"],
    previewCommand: ["bun", "run", "preview"],
    devRunner: "astro",
    expectedPort: 4321,
    defaultRoute: "/",
  },
  {
    alias: "better-skill-capped",
    cwd: "packages/better-skill-capped",
    devCommand: ["bun", "run", "start"],
    devRunner: "vite",
    expectedPort: 5173,
    defaultRoute: "/",
  },
  {
    alias: "scout-marketing",
    cwd: "packages/scout-for-lol/packages/frontend",
    devCommand: ["bun", "run", "dev"],
    buildCommand: ["bun", "run", "build"],
    previewCommand: ["bun", "run", "preview"],
    devRunner: "astro",
    expectedPort: 4321,
    defaultRoute: "/",
  },
  {
    alias: "scout-app",
    cwd: "packages/scout-for-lol",
    devCommand: ["bun", "run", "dev:design-audit"],
    devRunner: "scout-dev-web",
    serverEnv: { SCOUT_DESIGN_AUDIT_LOCAL_BOOT: "true" },
    // dev:web boots the backend (:3000 preferred) AND the Vite dev server; the
    // Vite port is what a browser actually navigates to (it proxies /trpc +
    // /api to the backend), so that's the port this entry probes/waits on.
    expectedPort: 5180,
    defaultRoute: "/app/",
    // Wait on a backend-backed path (Vite proxies /api → backend), not just the
    // SPA shell. The backend takes ~5s to open its listener after Vite is up;
    // probing /app/ alone would let the auth flow navigate to the proxied
    // /api/dev/login before the backend exists, yielding a proxy error.
    readyPath: "/api/version",
    requiresAuth: "scout-dev-login",
  },
  {
    alias: "media",
    cwd: "packages/media",
    // Fixture mode: the Vite dev server over a read-only fixture API, so a
    // capture needs no Plex, PostgreSQL, or Temporal. It signs in as the
    // owner; pass `--env MEDIA_FIXTURE_PERSONA=member` for the member view.
    devCommand: ["bun", "run", "dev:fixture"],
    devRunner: "vite",
    expectedPort: 7358,
    defaultRoute: "/",
    // Vite answers before the fixture API it proxies to; wait on the session
    // read so a capture never lands on the sign-in screen.
    readyPath: "/api/v1/me",
  },
  {
    alias: "streambot",
    cwd: "packages/streambot",
    // Builds `dist/web` and starts `test/web/preview.ts` with simulated Discord
    // OAuth (`/api/auth/discord/start?returnTo=<route>`), multi-slot playback,
    // playlists, sports, and history.
    devCommand: ["bun", "run", "preview:web"],
    devRunner: "port-env",
    expectedPort: 5188,
    defaultRoute: "/",
    requiresAuth: "streambot-preview-login",
  },
  {
    alias: "alert-dashboard",
    cwd: "packages/alert-dashboard",
    // Credential-free Hub fixture mode (`src/dev.ts --fixture`): boots the
    // in-memory fixture API (`API_PORT`) + Vite (`PORT`). Pass
    // `--env OPS_FIXTURE=default|volume|volume-aggregate` to switch datasets.
    devCommand: ["bun", "run", "dev:fixture"],
    devRunner: "hub-dev-fixture",
    expectedPort: 7342,
    defaultRoute: "/",
    readyPath: "/api/v1/summary",
  },
  {
    alias: "docs-wiki",
    cwd: "packages/docs/wiki",
    devCommand: ["bun", "run", "dev"],
    buildCommand: ["bun", "run", "build"],
    previewCommand: ["bun", "run", "preview"],
    devRunner: "astro",
    expectedPort: 4321,
    defaultRoute: "/",
  },
  {
    alias: "ts-mc-docs",
    cwd: "packages/ts-mc-docs",
    devCommand: ["bun", "run", "dev"],
    buildCommand: ["bun", "run", "build"],
    previewCommand: ["bun", "run", "preview"],
    devRunner: "astro",
    expectedPort: 4321,
    defaultRoute: "/",
  },
  {
    alias: "landing-pages",
    cwd: "packages/landing-pages",
    devCommand: ["bun", "run", "dev"],
    buildCommand: ["bun", "run", "build"],
    previewCommand: ["bun", "run", "preview"],
    devRunner: "astro",
    expectedPort: 4321,
    defaultRoute: "/",
  },
  {
    alias: "cross-compilers-site",
    cwd: "packages/cross-compilers-site",
    devCommand: ["bun", "run", "dev"],
    buildCommand: ["bun", "run", "build"],
    previewCommand: ["bun", "run", "preview"],
    devRunner: "astro",
    expectedPort: 4321,
    defaultRoute: "/",
  },
  {
    alias: "statically-typed",
    cwd: "packages/statically-typed",
    devCommand: ["bun", "run", "dev"],
    buildCommand: ["bun", "run", "build"],
    previewCommand: ["bun", "run", "preview"],
    devRunner: "port-env",
    expectedPort: 4326,
    defaultRoute: "/",
  },
  {
    alias: "resume",
    cwd: "packages/resume",
    devCommand: [],
    devRunner: "static-dir",
    staticDir: ".",
    expectedPort: 4327,
    defaultRoute: "/",
  },
  {
    alias: "webring",
    cwd: "packages/webring",
    devCommand: [],
    buildCommand: ["bun", "run", "typedoc"],
    devRunner: "static-dir",
    staticDir: "docs",
    expectedPort: 4328,
    defaultRoute: "/",
  },
];

export function resolvePackage(alias: string): PackageEntry {
  const entry = PACKAGES.find((p) => p.alias === alias);
  if (entry === undefined) {
    const known = PACKAGES.map((p) => p.alias).join(", ");
    throw new Error(`Unknown package "${alias}". Known aliases: ${known}`);
  }
  return entry;
}
