/**
 * Entry point of the mc-harness daemon. `toolkit mc daemon start` runs it
 * detached with `bun run <repo>/packages/mc-harness/src/daemon/main.ts`; it
 * must run from source because sandboxes stage the repo-built MCBridge.jar.
 */
import path from "node:path";
import { createHash } from "node:crypto";
import os from "node:os";
import { runCliWithErrorReporting } from "@shepherdjerred/bugsink-config/cli";
import { DEFAULT_DAEMON_TTL_SECONDS, MC_DIR } from "#protocol/paths.ts";
import { DockerSandboxProvider } from "#providers/docker/provider.ts";
import {
  MC_HARNESS_SERVICE_ACCOUNT,
  MC_SANDBOX_NAMESPACE,
  Kubectl,
} from "#providers/kubernetes/kubectl.ts";
import { KubernetesSandboxProvider } from "#providers/kubernetes/provider.ts";
import { LIVE_TOKEN_ENV } from "#protocol/live.ts";
import { SandboxProviders } from "#sandbox/backend.ts";
import { SandboxStore } from "#sandbox/record.ts";
import { LiveService } from "#src/live/service.ts";
import { liveKubeTarget } from "#src/live/status.ts";
import { liveGuardConfig, loadMcDaemonConfig } from "./config.ts";
import { logLine, startDaemon } from "./serve.ts";

const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..", "..");
const ttlRaw = Bun.env["TOOLKIT_MC_TTL_SECONDS"];
const ttlSeconds =
  ttlRaw !== undefined && /^\d+$/u.test(ttlRaw)
    ? Number(ttlRaw)
    : DEFAULT_DAEMON_TTL_SECONDS;

try {
  await runCliWithErrorReporting(
    {
      service: "toolkit-mc-daemon",
      component: "daemon",
      operation: "serve",
    },
    async () => {
      const config = await loadMcDaemonConfig();
      const store = new SandboxStore();
      const context = await config.value("mcKubeContext");
      const live = new LiveService({
        kubectl: new Kubectl(liveKubeTarget(context)),
        // Supplied once at daemon start (`op read` through the service-account
        // wrapper); never logged or returned.
        token: () => Bun.env[LIVE_TOKEN_ENV],
        config: () => liveGuardConfig(config),
        log: logLine,
      });
      await startDaemon({
        live,
        provider: new SandboxProviders(
          {
            docker: new DockerSandboxProvider({
              repoRoot,
              store,
              ...(Bun.env["TOOLKIT_MC_DIRECTORY"] === undefined
                ? {}
                : {
                    owner: `${os.userInfo().username}@${os.hostname()}:${createHash("sha256").update(MC_DIR).digest("hex").slice(0, 16)}`,
                  }),
            }),
            kubernetes: new KubernetesSandboxProvider({
              repoRoot,
              store,
              target: {
                context,
                namespace: MC_SANDBOX_NAMESPACE,
                as: MC_HARNESS_SERVICE_ACCOUNT,
              },
              log: logLine,
            }),
          },
          store,
        ),
        ttlSeconds,
        repoRoot,
      });
    },
  );
} catch (error) {
  logLine("fatal startup error", {
    error: error instanceof Error ? error.message : String(error),
  });
  throw error;
}
