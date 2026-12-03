import path from "node:path";
import { createScytheApp } from "#server/app.ts";
import { createRepositoryFromEnv } from "#server/index.ts";

const packageRoot = path.resolve(import.meta.dir, "..");

async function main(): Promise<void> {
  const port = Number(Bun.env["PORT"] ?? 7450);
  const vitePort = Number(Bun.env["VITE_PORT"] ?? 7451);
  const { repo, close } = createRepositoryFromEnv();
  const app = createScytheApp({ repo, serveClient: false });

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch: app.fetch,
    idleTimeout: 60,
  });

  console.warn(
    `Scythe API listening on http://127.0.0.1:${String(server.port)}`,
  );

  const viteProc = Bun.spawn(["bunx", "vite", "--port", String(vitePort)], {
    cwd: packageRoot,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });

  let shuttingDown = false;
  const cleanup = async (exitCode: number) => {
    if (shuttingDown) return;
    shuttingDown = true;
    viteProc.kill("SIGTERM");
    await Promise.race([
      viteProc.exited,
      new Promise<void>((resolve) => {
        setTimeout(() => {
          viteProc.kill("SIGKILL");
          resolve();
        }, 3000);
      }),
    ]);
    await server.stop(true);
    await close();
    process.exit(exitCode);
  };

  process.on("SIGINT", () => {
    void cleanup(0);
  });
  process.on("SIGTERM", () => {
    void cleanup(0);
  });

  const code = await viteProc.exited;
  await cleanup(code);
}

await main();
