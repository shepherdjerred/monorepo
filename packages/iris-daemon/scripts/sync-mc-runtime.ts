import path from "node:path";
import { MC_RUNTIME_DIR } from "#src/node/gates/mc-host-env.ts";

/** `DAEMON_ENTRY` in mc-harness: the path toolkit starts under a runtime root. */
const DAEMON_ENTRY = "packages/mc-harness/src/daemon/main.ts";

type Run = (
  cmd: readonly string[],
  options?: { readonly cwd?: string; readonly stdin?: string },
) => Promise<string>;

/**
 * Deploys the mc daemon as one bundled file, like the browser daemon. It keeps
 * the repository path (and `.ts` name) that toolkit starts and that identifies
 * the daemon's process. The bundle serves live tsmc only: sandboxes stage files
 * from a checkout, which this host does not have.
 */
export async function syncMcRuntime(
  repoRoot: string,
  remoteHost: string,
  run: Run,
): Promise<void> {
  const harness = path.join(repoRoot, "packages", "mc-harness");
  await run(["bun", "run", "build"], { cwd: harness });
  const entry = `~/.iris/app/${MC_RUNTIME_DIR}/${DAEMON_ENTRY}`;
  const ssh = ["ssh", "-o", "BatchMode=yes", remoteHost, "bash", "-s"];
  await run(ssh, {
    stdin: `set -euo pipefail\nmkdir -p ${path.posix.dirname(entry)}\n`,
  });
  await run([
    "rsync",
    "-az",
    path.join(harness, "dist", "daemon", "main.js"),
    `${remoteHost}:${entry}`,
  ]);
  // A running daemon keeps the old bundle; the next live command starts this one.
  await run(ssh, {
    stdin:
      "set -euo pipefail\nif [ -S ~/.toolkit/mc/daemon.sock ] && [ -x ~/.iris/app/toolkit ]; then ~/.iris/app/toolkit mc daemon stop; fi\n",
  });
}
