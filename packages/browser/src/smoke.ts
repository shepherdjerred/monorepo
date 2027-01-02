import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildSubprocessEnv } from "#config";

const SMOKE_PORT = 17_490;
const SMOKE_TOKEN = "smoke-only-browser-bearer-token-32ch";
const BROWSER_ROOT = path.join(import.meta.dirname, "..");

const workDir = await mkdtemp(path.join(os.tmpdir(), "browser-smoke-"));
const baseUrl = `http://127.0.0.1:${String(SMOKE_PORT)}`;

// The image's CMD, which the chart runs unchanged. It starts Xvfb itself.
const proc = Bun.spawn(["bun", "src/server/cluster-entry.ts"], {
  cwd: BROWSER_ROOT,
  env: buildSubprocessEnv({
    HOST: "127.0.0.1",
    PORT: String(SMOKE_PORT),
    ENVIRONMENT: "test",
    FEATURE_FLAGS_MODE: "disabled",
    BROWSER_DATA_DIR: path.join(workDir, "data"),
    BROWSER_EXTENSIONS_DIR: path.join(workDir, "extensions"),
    BROWSER_TOKEN_LOCAL: SMOKE_TOKEN,
  }),
  stdout: "pipe",
  stderr: "pipe",
  windowsHide: true,
});

async function waitForReady(): Promise<void> {
  const deadline = Date.now() + 25_000;
  let lastDetail = "no response";
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      const stderr = await new Response(proc.stderr).text();
      throw new Error(
        `cluster-entry exited early (${String(proc.exitCode)}): ${stderr}`,
      );
    }
    try {
      const [health, ready] = await Promise.all([
        fetch(`${baseUrl}/healthz`, { signal: AbortSignal.timeout(5000) }),
        fetch(`${baseUrl}/readyz`, { signal: AbortSignal.timeout(5000) }),
      ]);
      if (health.ok && ready.ok) return;
      lastDetail = `health=${String(health.status)} ready=${String(ready.status)} body=${await ready.text()}`;
    } catch (error) {
      lastDetail = error instanceof Error ? error.message : String(error);
    }
    await Bun.sleep(250);
  }
  throw new Error(`browser smoke timed out: ${lastDetail}`);
}

try {
  await waitForReady();
  const [metricsRes, unauthRes, authRes] = await Promise.all([
    fetch(`${baseUrl}/metrics`, { signal: AbortSignal.timeout(5000) }),
    fetch(`${baseUrl}/trpc/status`, { signal: AbortSignal.timeout(5000) }),
    fetch(`${baseUrl}/trpc/status`, {
      headers: { authorization: `Bearer ${SMOKE_TOKEN}` },
      signal: AbortSignal.timeout(5000),
    }),
  ]);
  const metricsText = await metricsRes.text();
  if (
    !metricsRes.ok ||
    !metricsText.includes("browser_sessions_active") ||
    unauthRes.status !== 401 ||
    !authRes.ok
  ) {
    throw new Error(
      `browser smoke assertions failed (metrics=${String(metricsRes.status)}, unauth=${String(unauthRes.status)}, auth=${String(authRes.status)})`,
    );
  }
} finally {
  proc.kill();
  await proc.exited;
  await rm(workDir, { recursive: true, force: true });
}
