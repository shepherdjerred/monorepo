import { FreeHandGatewayRunner } from "#src/brain/agent-runner.ts";
import { isAutonomousHeartbeatCall } from "#src/brain/delegate-runner.ts";
import { startBackupServer } from "#src/backup/backup-server.ts";
import { PhotonBridge } from "#src/channels/photon/photon-bridge.ts";
import { ensureIrisDirectories, loadDaemonConfig } from "#src/config/paths.ts";
import { ApprovalBroker } from "#src/node/approval-broker.ts";
import { createPermissionVault } from "#src/node/permissions/vault-client.ts";
import { updateGuardInBackground } from "#src/guard/update.ts";
import { guardSandbox } from "#src/node/sandbox/escape-check.ts";
import { LocalJobsSeatbeltTarget } from "#src/node/seatbelt-target.ts";
import { createIrisApp } from "#src/server/app.ts";
import { startKvmProxyServer } from "#src/server/kvm-proxy.ts";
import { FileSqliteSessionStore } from "#src/store/session-store.ts";

/** Bun refuses more than 128 MB by default, which is too small for a video. */
const MAX_REQUEST_BYTES = 512 * 1024 * 1024;

const RUN_STOP_TIMEOUT_MS = 5000;

async function main(): Promise<void> {
  const config = await loadDaemonConfig();
  await ensureIrisDirectories(config);

  const store = new FileSqliteSessionStore(config);
  await store.initialize();

  const permissionVault = createPermissionVault(config);
  const target = new LocalJobsSeatbeltTarget(config, {
    vault: permissionVault,
    isAutonomousCall: isAutonomousHeartbeatCall,
  });
  const runner = new FreeHandGatewayRunner({ config, store, target });
  const broker = new ApprovalBroker({
    config,
    store,
    execTokens: target.execTokens,
    permissionVault,
    getActiveMessageId: (sessionId) =>
      runner.getActiveRunInfo(sessionId)?.messageId,
    startChatTurn: (input) => runner.startAssistantTurn(input),
    executeDelegate: async (req) => {
      const outcome = await runner.runDelegated({
        sessionId: req.sessionId,
        prompt: req.prompt,
        ...(req.modelId === undefined ? {} : { modelId: req.modelId }),
        maxSteps: req.maxSteps,
        depth: req.depth,
        ...(req.outFile === undefined ? {} : { outFile: req.outFile }),
        ...(req.label === undefined ? {} : { label: req.label }),
        webSearch: req.webSearch,
      });
      return {
        ok: outcome.ok,
        exitCode: outcome.ok ? 0 : 1,
        stdout: outcome.text,
        ...(outcome.error === undefined ? {} : { error: outcome.error }),
      };
    },
  });
  await broker.start();
  const guardUpdate = updateGuardInBackground(config, broker.permissions);
  const sandboxGuard = guardSandbox({ config, store, target });

  const photonBridge = new PhotonBridge({ config, store, runner, broker });
  photonBridge.start();

  const app = createIrisApp({
    config,
    store,
    runner,
    broker,
    getPhotonStatus: () => photonBridge.getStatus(),
    getSandboxState: () => target.sandboxState,
  });

  const server = Bun.serve({
    hostname: config.host,
    port: config.port,
    idleTimeout: 0,
    maxRequestBodySize: MAX_REQUEST_BYTES,
    fetch: app.fetch,
  });

  const kvmProxy = startKvmProxyServer(config);
  const backupServer = startBackupServer(config);

  process.stderr.write(
    `iris-daemon listening on http://${config.host}:${String(server.port)} (home=${config.irisHome}${kvmProxy === null ? "" : `, kvmProxy=:${String(kvmProxy.port)}`}${backupServer === null ? "" : `, backup=:${String(backupServer.port)}`}, photon=${photonBridge.getStatus().state})\n`,
  );

  const shutdown = async () => {
    await photonBridge.stop();
    await broker.stop();
    if (kvmProxy !== null) await kvmProxy.stop(true);
    if (backupServer !== null) await backupServer.stop(true);
    await server.stop(true);
    // A tool that ignores being stopped must not hold up a restart.
    await Promise.race([runner.stop(), Bun.sleep(RUN_STOP_TIMEOUT_MS)]);
    store.close();
    process.exit(0);
  };

  process.on("SIGINT", () => {
    void shutdown();
  });
  process.on("SIGTERM", () => {
    void shutdown();
  });

  await Promise.all([sandboxGuard, guardUpdate]);
}

await main();
