import { rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const checkout = fileURLToPath(new URL("../../..", import.meta.url));
const portScript = fileURLToPath(
  new URL("../../../scripts/lib/e2e/e2e-port.ts", import.meta.url),
);

function pickPort(
  envVar: string,
  excluded: readonly number[] = [],
): { port: number; reuseExistingServer: boolean } {
  const proc = Bun.spawnSync(
    [process.execPath, portScript, checkout, envVar, ...excluded.map(String)],
    { env: Bun.env, stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  if (proc.exitCode !== 0) {
    throw new Error(proc.stderr.toString() || `failed to resolve ${envVar}`);
  }
  const [portText = "", reuseFlag = "0"] = proc.stdout.toString().split(":");
  const port = Number(portText);
  Bun.env[`_PLAYWRIGHT_RESOLVED_${envVar}`] = String(port);
  return { port, reuseExistingServer: reuseFlag === "1" };
}

export function deliveryServers() {
  const mainServer = pickPort("DELIVERY_E2E_PORT");
  const modelServer = pickPort("DELIVERY_MODEL_E2E_PORT", [mainServer.port]);
  if (mainServer.port === modelServer.port) {
    throw new Error("Delivery browser harnesses require distinct ports");
  }
  return { mainServer, modelServer };
}

type Harness = "release" | "model";

const reports = "../../.ci-reports/junit/shepherdjerred__delivery";

export function reportPath(harness?: Harness, directory = reports) {
  const name =
    harness === "model" ? "playwright-shard-model.xml" : "playwright.xml";
  return path.join(directory, name);
}

async function playwright(args: string[], harness?: Harness) {
  const env: Record<string, string | undefined> = Bun.env;
  const child = Bun.spawn(
    [process.execPath, "--no-install", "--bun", "playwright", "test", ...args],
    {
      env: { ...env, _DELIVERY_PLAYWRIGHT_HARNESS: harness },
      windowsHide: true,
      stdin: harness === undefined ? "inherit" : "ignore",
      stdout: "inherit",
      stderr: "inherit",
    },
  );
  // Playwright handles SIGINT by shutting down its workers and web server.
  const interrupt = () => {
    child.kill("SIGINT");
  };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    return await child.exited;
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}

export async function runPair(
  directory: string,
  run: (harness: Harness) => Promise<number>,
) {
  const results = await Promise.allSettled(
    (["release", "model"] as const).map(async (harness) => {
      const report = reportPath(harness, directory);
      await rm(report, { force: true });
      const code = await run(harness);
      if (code !== 0)
        throw new Error(`${harness} Playwright exited ${String(code)}`);
      if (Bun.file(report).size === 0)
        throw new Error(`Missing or empty Playwright report: ${report}`);
    }),
  );
  const failures: unknown[] = [];
  for (const result of results) {
    if (result.status === "rejected") failures.push(result.reason);
  }
  if (failures.length > 0)
    throw new AggregateError(failures, "Delivery browser tests failed");
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  if (Bun.env["CI"] !== "true" || args.length > 0) {
    process.exitCode = await playwright(args);
  } else {
    // Select both ports once before either child can start its server.
    deliveryServers();
    await runPair(reports, (harness) => playwright([], harness));
  }
}
