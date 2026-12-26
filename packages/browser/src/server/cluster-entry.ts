import path from "node:path";
import {
  reportConsoleError,
  runWithConsoleErrorReporting,
} from "@shepherdjerred/console-server";
import type { ScopeName } from "#contract/schemas.ts";
import { BrowserManager } from "#core/manager.ts";
import { clearProfileLocks } from "#core/profile-locks.ts";
import { EXTENSIONS_MANIFEST_REL } from "#protocol/paths.ts";
import { createBearerScopeResolver, createBrowserApp } from "./app.ts";
import { readClusterRuntimeSettings } from "./cluster-flags.ts";
import { startVirtualDisplay } from "./virtual-display.ts";

const SCOPE_ENV_VARS: readonly (readonly [string, ScopeName])[] = [
  ["BROWSER_TOKEN_STREAMBOT", "streambot"],
  ["BROWSER_TOKEN_TEMPORAL", "temporal"],
  ["BROWSER_TOKEN_MEDIA", "media"],
  ["BROWSER_TOKEN_BAZARR", "bazarr"],
  ["BROWSER_TOKEN_HUB", "hub"],
  ["BROWSER_TOKEN_DEVICE", "device"],
  ["BROWSER_TOKEN_LOCAL", "local"],
];

const REAP_MIN_INTERVAL_MS = 60_000;

export function loadClusterTokens(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): Map<string, ScopeName> {
  const map = new Map<string, ScopeName>();
  for (const [envName, scope] of SCOPE_ENV_VARS) {
    const value = env[envName]?.trim();
    if (value !== undefined && value.length > 0) {
      map.set(value, scope);
    }
  }
  return map;
}

async function reapExpiredSessions(manager: BrowserManager): Promise<void> {
  try {
    await manager.reapExpired();
  } catch (error) {
    reportConsoleError(error);
  }
}

export async function startClusterServer(): Promise<void> {
  const port = Number(Bun.env["PORT"] ?? "7490");
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`Invalid PORT: ${String(Bun.env["PORT"])}`);
  }
  const bind = Bun.env["HOST"] ?? Bun.env["BROWSER_BIND"] ?? "0.0.0.0";
  const dataDir = Bun.env["BROWSER_DATA_DIR"] ?? "/data";
  const extensionsDir =
    Bun.env["BROWSER_EXTENSIONS_DIR"] ?? "/opt/browser-extensions";
  const browsersDir = Bun.env["BROWSER_BINARIES_DIR"] ?? "/ms-playwright";
  const manifestPath =
    Bun.env["BROWSER_EXTENSIONS_MANIFEST"] ??
    path.resolve(
      import.meta.dirname,
      "..",
      "..",
      "..",
      "..",
      EXTENSIONS_MANIFEST_REL,
    );

  const tokens = loadClusterTokens();
  if (tokens.size === 0) {
    throw new Error(
      "No BROWSER_TOKEN_* credentials configured; refusing to start unauthenticated cluster browser",
    );
  }

  const flagsDisabled = Bun.env["FEATURE_FLAGS_MODE"] === "disabled";
  const settings = await readClusterRuntimeSettings({
    stage: Bun.env["ENVIRONMENT"] ?? "production",
    disabled: flagsDisabled,
  });
  // Headed Chromium inherits DISPLAY from this process.
  const virtualDisplay = await startVirtualDisplay();
  Bun.env["DISPLAY"] = virtualDisplay.display;
  // The volume has one writer and no browser runs yet, so every lock is stale.
  const profilesDir = path.join(dataDir, "profiles");
  const cleared = await clearProfileLocks(profilesDir);
  if (cleared.length > 0) {
    console.warn(
      JSON.stringify({ message: "cleared_stale_profile_locks", cleared }),
    );
  }
  const manager = new BrowserManager({
    host: Bun.env["BROWSER_HOST_NAME"] ?? "cluster-browser",
    hostKind: "cluster",
    profilesDir,
    extensionsDir,
    browsersDir,
    recordingsDir: path.join(dataDir, "recordings"),
    reportsDir: path.join(dataDir, "reports"),
    failureReportsEnabled: settings.failureReportsEnabled,
    onReportSaveError: reportConsoleError,
    extensionsManifestPath: manifestPath,
    idpiMode: settings.idpiMode,
    useXvfbForStealth: settings.useXvfbForStealth,
    maxEphemeralContexts: settings.maxEphemeralContexts,
    maxPersistentBrowsers: settings.maxPersistentBrowsers,
  });
  await manager.init();

  const app = createBrowserApp({
    manager,
    resolveScope: createBearerScopeResolver(tokens),
    reportError: reportConsoleError,
  });

  let lastReapAt = Date.now();
  const server = Bun.serve({
    hostname: bind,
    port,
    fetch: (request) => {
      const now = Date.now();
      if (now - lastReapAt >= REAP_MIN_INTERVAL_MS) {
        lastReapAt = now;
        void reapExpiredSessions(manager);
      }
      return app.fetch(request);
    },
  });

  const stopping = new AbortController();
  const shutdown = async (exitCode: number): Promise<void> => {
    if (stopping.signal.aborted) return;
    stopping.abort();
    await server.stop(true);
    await manager.shutdown();
    await virtualDisplay.stop();
    process.exit(exitCode);
  };

  // Headed sessions cannot work without the display, so let the pod restart.
  void (async () => {
    const exitCode = await virtualDisplay.exited;
    if (stopping.signal.aborted) return;
    reportConsoleError(
      new Error(`Virtual display exited with code ${String(exitCode)}`),
    );
    await shutdown(1);
  })();

  process.on("SIGTERM", () => {
    void shutdown(0);
  });
  process.on("SIGINT", () => {
    void shutdown(0);
  });
}

if (import.meta.main) {
  await runWithConsoleErrorReporting(startClusterServer);
}
