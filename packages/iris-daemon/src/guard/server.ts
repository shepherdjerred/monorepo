import { chmod, exists, mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { createGuardApp, type GuardExecutor } from "#src/guard/app.ts";
import { defaultHostCliExecutor } from "#src/node/broker-executors.ts";
import {
  createPermissionVault,
  readBrokerToken,
} from "#src/node/permissions/vault-client.ts";

export type GuardPaths = ReturnType<typeof guardPaths>;

/** Everything the guard owns. `app` links to the release the vault installed. */
export function guardPaths(stateDir: string) {
  const secretsDir = path.join(stateDir, "secrets");
  return {
    stateDir,
    secretsDir,
    tokenPath: path.join(secretsDir, "guard-token"),
    vaultTokenPath: path.join(secretsDir, "vault-token"),
    socketPath: path.join(stateDir, "run", "guard.sock"),
    workDir: path.join(stateDir, "work"),
  } as const;
}

async function requireToken(tokenPath: string): Promise<string> {
  const token = await readBrokerToken(tokenPath);
  if (token === null) throw new Error(`No token in ${tokenPath}`);
  return token;
}

// Exact paths: a wildcard `Bun.Glob` scan skips sockets.
const DAEMONS = [
  { socket: "mc/daemon.sock", tool: "mc", args: [] },
  {
    socket: "discord/identities/storm/daemon.sock",
    tool: "discord",
    args: ["--as", "storm"],
  },
  {
    socket: "discord/identities/me/daemon.sock",
    tool: "discord",
    args: ["--as", "me"],
  },
] as const;

/** Daemons from the previous release would keep running its code. */
export async function stopOldDaemons(
  paths: Pick<GuardPaths, "stateDir" | "workDir">,
  execute: GuardExecutor,
): Promise<void> {
  const toolkitDir = path.join(paths.stateDir, ".toolkit");
  await mkdir(toolkitDir, { recursive: true });
  for (const { socket, tool, args } of DAEMONS) {
    if (!(await exists(path.join(toolkitDir, socket)))) continue;
    const stopped = await execute(
      {
        action: "host_cli",
        sessionId: "guard",
        idempotencyKey: crypto.randomUUID(),
        tool,
        args: ["daemon", "stop", ...args],
      },
      paths.workDir,
    );
    if (!stopped.ok) {
      console.error(
        `Could not stop the old ${[tool, ...args].join(" ")} daemon: ${stopped.stderr ?? stopped.error ?? "no reason given"}`,
      );
    }
  }
}

export async function startGuardServer(
  paths: GuardPaths,
  vaultSocketPath: string,
): Promise<{ readonly stop: () => Promise<void> }> {
  process.umask(0o077);
  await mkdir(paths.workDir, { recursive: true, mode: 0o700 });
  // A restart can interrupt a command before it cleans up after itself.
  for (const name of await readdir(paths.workDir)) {
    await rm(path.join(paths.workDir, name), { recursive: true, force: true });
  }
  const execute: GuardExecutor = (req, cwd) =>
    defaultHostCliExecutor(req, cwd, {
      irisHome: paths.stateDir,
      secretsDir: paths.secretsDir,
    });
  await stopOldDaemons(paths, execute);
  const app = createGuardApp({
    token: await requireToken(paths.tokenPath),
    vault: createPermissionVault({
      vaultBrokerTokenPath: paths.vaultTokenPath,
      vaultRequestSocketPath: vaultSocketPath,
    }),
    execute,
    workDir: paths.workDir,
  });
  await rm(paths.socketPath, { force: true });
  const server = Bun.serve({
    unix: paths.socketPath,
    fetch: (request, bun) => {
      bun.timeout(request, 0);
      return app.fetch(request);
    },
  });
  // Iris runs as another user. The token decides who may ask.
  await chmod(paths.socketPath, 0o666);
  return {
    stop: async () => {
      await server.stop(true);
      await rm(paths.socketPath, { force: true });
    },
  };
}
