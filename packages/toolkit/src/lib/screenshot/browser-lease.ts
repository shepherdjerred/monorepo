/**
 * Lease tracking for `@shepherdjerred/browser` sessions and tabs created by
 * `toolkit screenshot`, written under `${TOOLKIT_TEND_DIR ?? ~/.toolkit/tend}/leases/<id>.json`.
 */
import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import nodePath from "node:path";

export type ScreenshotLeaseKind = "browser" | "pinchtab";

export type ScreenshotLease<
  K extends ScreenshotLeaseKind = ScreenshotLeaseKind,
> = {
  version: 1;
  id: string;
  kind: K;
  target: string;
  ownerPid: number;
  processStart: string;
  createdAt: string;
  expiresAt: string;
};

export type ScreenshotLeaseHandle<
  K extends ScreenshotLeaseKind = ScreenshotLeaseKind,
> = {
  lease: ScreenshotLease<K>;
  filePath: string;
  release: () => Promise<void>;
};

export type BrowserLease = ScreenshotLease<"browser">;
export type BrowserLeaseHandle = ScreenshotLeaseHandle<"browser">;

const DEFAULT_MIN_LEASE_TTL_MS = 5 * 60_000;
let cachedOwnProcessStart: string | undefined;

function probeProcessStartCommand(pid: number): string | undefined {
  const command =
    process.platform === "win32"
      ? [
          "powershell",
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `(Get-Process -Id ${String(pid)}).StartTime.ToUniversalTime().ToString('o')`,
        ]
      : ["ps", "-o", "lstart=", "-p", String(pid)];
  try {
    const result = Bun.spawnSync(command, {
      env: { ...Bun.env, TZ: "UTC", LC_ALL: "C" },
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    if (result.exitCode !== 0) return undefined;
    const text = result.stdout.toString().trim();
    return text.length > 0 ? text : undefined;
  } catch {
    return undefined;
  }
}

function readProcessStart(pid: number): string {
  if (cachedOwnProcessStart !== undefined && pid === process.pid) {
    return cachedOwnProcessStart;
  }
  const resolved =
    probeProcessStartCommand(pid) ??
    new Date(Date.now() - Math.round(process.uptime() * 1000)).toISOString();
  if (pid === process.pid) cachedOwnProcessStart = resolved;
  return resolved;
}

export function resolveTendLeasesDir(): string {
  const tendDir =
    Bun.env["TOOLKIT_TEND_DIR"] ??
    nodePath.join(os.homedir(), ".toolkit", "tend");
  return nodePath.join(tendDir, "leases");
}

export async function createScreenshotLease<K extends ScreenshotLeaseKind>(
  kind: K,
  target: string,
  timeoutMs = 60_000,
): Promise<ScreenshotLeaseHandle<K>> {
  const id = randomUUID();
  const now = Date.now();
  const ttlMs = Math.max(timeoutMs * 2, DEFAULT_MIN_LEASE_TTL_MS);
  const lease: ScreenshotLease<K> = {
    version: 1,
    id,
    kind,
    target,
    ownerPid: process.pid,
    processStart: readProcessStart(process.pid),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttlMs).toISOString(),
  };

  const leasesDir = resolveTendLeasesDir();
  await mkdir(leasesDir, { recursive: true });
  const filePath = nodePath.join(leasesDir, `${id}.json`);
  await writeFile(filePath, `${JSON.stringify(lease, null, 2)}\n`, "utf8");

  let released = false;
  return {
    lease,
    filePath,
    release: async (): Promise<void> => {
      if (released) return;
      released = true;
      await rm(filePath, { force: true });
    },
  };
}

export function createBrowserLease(
  target: string,
  timeoutMs = 60_000,
): Promise<BrowserLeaseHandle> {
  return createScreenshotLease("browser", target, timeoutMs);
}
