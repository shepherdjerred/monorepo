import path from "node:path";
import {
  reportConsoleError,
  runWithConsoleErrorReporting,
} from "@shepherdjerred/console-server";
import {
  loadClusterBootstrapConfig,
  loadClusterTokens,
  setDisplayEnv,
} from "#config";
import { BrowserManager } from "#core/manager.ts";
import { clearProfileLocks } from "#core/profile-locks.ts";
import { EXTENSIONS_MANIFEST_REL } from "#protocol/paths.ts";
import { createBearerScopeResolver, createBrowserApp } from "./app.ts";
import { readClusterRuntimeSettings } from "./cluster-flags.ts";
import { startVirtualDisplay } from "./virtual-display.ts";

const REAP_MIN_INTERVAL_MS = 60_000;

async function reapExpiredSessions(manager: BrowserManager): Promise<void> {
  try {
    await manager.reapExpired();
  } catch (error) {
    reportConsoleError(error);
  }
}

export async function startClusterServer(): Promise<void> {
  const defaultManifestPath = path.resolve(
    import.meta.dirname,
    "..",
    "..",
    "..",
    "..",
    EXTENSIONS_MANIFEST_REL,
  );
  const bootstrap = loadClusterBootstrapConfig({ defaultManifestPath });
  const {
    port,
    bind,
    dataDir,
    extensionsDir,
    browsersDir,
    manifestPath,
    flagsDisabled,
    environment,
    hostName,
  } = bootstrap;

  const tokens = loadClusterTokens();
  if (tokens.size === 0) {
    throw new Error(
      "No BROWSER_TOKEN_* credentials configured; refusing to start unauthenticated cluster browser",
    );
  }

  const settings = await readClusterRuntimeSettings({
    stage: environment,
    disabled: flagsDisabled,
  });
  // Headed Chromium inherits DISPLAY from this process.
  const virtualDisplay = await startVirtualDisplay();
  setDisplayEnv(virtualDisplay.display);
  // The volume has one writer and no browser runs yet, so every lock is stale.
  const profilesDir = path.join(dataDir, "profiles");
  const cleared = await clearProfileLocks(profilesDir);
  if (cleared.length > 0) {
    console.warn(
      JSON.stringify({ message: "cleared_stale_profile_locks", cleared }),
    );
  }
  const manager = new BrowserManager({
    host: hostName,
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
