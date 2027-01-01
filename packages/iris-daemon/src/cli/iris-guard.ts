import { guardPaths, startGuardServer } from "#src/guard/server.ts";

const [
  sub = "serve",
  stateDir = "/private/var/lib/iris-guard",
  vaultSocket = "/private/var/run/iris-vault/guard.sock",
] = process.argv.slice(2);
const paths = guardPaths(stateDir);

async function serve(): Promise<void> {
  const server = await startGuardServer(paths, vaultSocket);
  process.stderr.write(`iris-guard listening on ${paths.socketPath}\n`);
  const { promise, resolve } = Promise.withResolvers<undefined>();
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      resolve(undefined);
    });
  }
  await promise;
  await server.stop();
  process.exit(0);
}

async function health(): Promise<void> {
  const res = await fetch("http://guard.local/healthz", {
    unix: paths.socketPath,
    signal: AbortSignal.timeout(5000),
  });
  process.stdout.write(`${await res.text()}\n`);
  if (!res.ok) process.exit(1);
}

if (sub === "serve") {
  await serve();
} else if (sub === "health") {
  await health();
} else {
  process.stderr.write(
    "Usage: iris-guard <serve | health> [state-dir] [vault-socket]\n",
  );
  process.exit(2);
}
