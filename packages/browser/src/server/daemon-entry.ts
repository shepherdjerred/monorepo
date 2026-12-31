import { mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  flushCliErrors,
  reportCliError,
  runCliWithErrorReporting,
} from "@shepherdjerred/console-server";
import {
  jsonlLogger,
  parseTtl,
  serveUnixDaemon,
} from "@shepherdjerred/unix-socket-daemon";
import { DaemonStateSchema } from "#contract/fleet-schemas.ts";
import { IdpiBlockModeSchema } from "#contract/schemas.ts";
import { BrowserManager } from "#core/manager.ts";
import { loadSecretFillConfig } from "#core/secret-fill.ts";
import {
  DAEMON_ENTRY,
  DEFAULT_DAEMON_TTL_SECONDS,
  EXTENSIONS_MANIFEST_REL,
  PROTOCOL_VERSION,
  resolveBrowserPaths,
} from "#protocol/paths.ts";
import {
  DEFAULT_NAVIGATION_POLICY,
  type NavigationPolicy,
} from "#security/policy.ts";
import { createBrowserApp } from "./app.ts";

async function pushHeartbeatIfConfigured(
  manager: BrowserManager,
  log: (message: string, extra?: Record<string, unknown>) => void,
): Promise<void> {
  const hubUrl = Bun.env["BROWSER_HUB_URL"]?.trim();
  const deviceToken = Bun.env["BROWSER_DEVICE_TOKEN"]?.trim();
  if (
    hubUrl === undefined ||
    deviceToken === undefined ||
    hubUrl.length === 0 ||
    deviceToken.length === 0
  ) {
    return;
  }
  try {
    const status = await manager.status("local");
    const response = await fetch(
      `${hubUrl.replace(/\/$/u, "")}/trpc/fleet.heartbeat`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${deviceToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          host: status.host,
          platform: status.platform,
          protocolVersion: status.protocolVersion,
          chromiumVersion: status.chromiumVersion,
          sharedPoolRunning: status.sharedPoolRunning,
          extensions: status.extensions,
          sessions: status.sessions,
          profiles: status.profiles,
          tabs: status.tabs,
          recentEvents: status.recentEvents.slice(-50),
          reportedAt: new Date().toISOString(),
        }),
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!response.ok) {
      log("heartbeat rejected", { status: response.status });
    }
  } catch (error) {
    log("heartbeat failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** This machine's names and addresses, except loopback. */
export function ownHosts(
  hostname: string = os.hostname(),
  interfaces: ReturnType<typeof os.networkInterfaces> = os.networkInterfaces(),
): readonly string[] {
  const name = (hostname.split(".")[0] ?? "").toLowerCase();
  const addresses = Object.values(interfaces)
    .flatMap((entries) => entries ?? [])
    .filter((entry) => !entry.internal)
    .map((entry) => entry.address.split("%")[0] ?? "");
  return [
    name,
    `${name}.local`,
    `${name}.*.ts.net`,
    ...new Set(addresses),
  ].filter((host) => host !== "");
}

export async function runLocalDaemon(): Promise<void> {
  const paths = resolveBrowserPaths();
  await mkdir(paths.logsDir, { recursive: true, mode: 0o700 });
  const log = jsonlLogger(paths.logsDir);
  log("browser daemon initializing", { pid: process.pid });

  const ttlRaw = Bun.env["TOOLKIT_BROWSER_DAEMON_TTL"];
  const ttlSeconds =
    ttlRaw !== undefined && ttlRaw.trim().length > 0
      ? parseTtl(ttlRaw.trim())
      : DEFAULT_DAEMON_TTL_SECONDS;

  const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..", "..");
  const manifestPath = path.join(repoRoot, EXTENSIONS_MANIFEST_REL);
  const parsedMode = IdpiBlockModeSchema.safeParse(
    Bun.env["BROWSER_IDPI_MODE"],
  );
  const idpiMode = parsedMode.success ? parsedMode.data : "untrusted-external";

  const secretFill = await loadSecretFillConfig(paths.rootDir);
  const navigationPolicy: NavigationPolicy =
    secretFill === undefined
      ? DEFAULT_NAVIGATION_POLICY
      : {
          ...DEFAULT_NAVIGATION_POLICY,
          // Iris approves its own actions on these sites, so the browser it
          // drives must not reach them under any name.
          blockedLoopbackPorts: [8443, 8444, 8445, 8446],
          blockedHosts: ownHosts(),
        };

  let lastActivity = Date.now();
  const manager = new BrowserManager({
    hostKind: "workstation",
    profilesDir: paths.profilesDir,
    extensionsDir: paths.extensionsDir,
    browsersDir: paths.browsersDir,
    recordingsDir: paths.recordingsDir,
    reportsDir: paths.reportsDir,
    onReportSaveError: (error) => {
      reportCliError(error, {
        service: "toolkit-browser-daemon",
        component: "daemon",
        operation: "report-save",
      });
      log("failure report could not be saved", {
        error: error instanceof Error ? error.message : String(error),
      });
    },
    extensionsManifestPath: manifestPath,
    idpiMode,
    navigationPolicy,
    secretFill,
    onActivity: () => {
      lastActivity = Date.now();
    },
  });
  await manager.init();

  // AF_UNIX socket mode 0600 restricts access strictly to the current OS user.
  const app = createBrowserApp({
    manager,
    resolveScope: () => "local",
    reportError: (error) => {
      reportCliError(error, {
        service: "toolkit-browser-daemon",
        component: "daemon",
        operation: "request",
      });
    },
  });

  const initialStatus = await manager.status("local");
  log("browser daemon starting", {
    socketPath: paths.socketPath,
    ttlSeconds,
    host: manager.host,
    chromiumVersion: initialStatus.chromiumVersion,
  });
  void pushHeartbeatIfConfigured(manager, log);

  await serveUnixDaemon({
    socketPath: paths.socketPath,
    statePath: paths.statePath,
    state: DaemonStateSchema.parse({
      pid: process.pid,
      startedAt: manager.startedAt,
      protocolVersion: PROTOCOL_VERSION,
      socketPath: paths.socketPath,
      ttlSeconds,
      entry: DAEMON_ENTRY,
    }),
    marker: DAEMON_ENTRY,
    ttlSeconds,
    tickMs: 30_000,
    lastActivity: () => lastActivity,
    handle: (_url, request) => {
      lastActivity = Date.now();
      return app.fetch(request);
    },
    onTick: async () => {
      const reaped = await manager.reapExpired();
      if (reaped.length > 0) {
        log("reaped expired browser sessions", { reaped });
      }
      await pushHeartbeatIfConfigured(manager, log);
    },
    onShutdown: async () => {
      log("browser daemon shutting down");
      await manager.shutdown();
    },
    onError: (error, phase) => {
      reportCliError(error, {
        service: "toolkit-browser-daemon",
        component: "daemon",
        operation: phase,
      });
    },
    flushErrors: () => flushCliErrors(),
    log,
  });
}

if (import.meta.main) {
  await runCliWithErrorReporting(
    {
      service: "toolkit-browser-daemon",
      component: "daemon",
      operation: "serve",
    },
    runLocalDaemon,
  );
}
