import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ApprovalRequest } from "@shepherdjerred/iris-protocol/approvals";
import { vi } from "vitest";
import { ensureIrisDirectories, loadDaemonConfig } from "#src/config/paths.ts";
import { ApprovalBroker } from "#src/node/approval-broker.ts";
import { FileSqliteSessionStore } from "#src/store/session-store.ts";

export async function createGateBrokerHarness(
  prefix: string,
  tempDirs: string[],
  options: {
    readonly isAutonomous?: boolean;
    readonly isAutonomousCall?: () => boolean;
  } = {},
) {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  const config = await loadDaemonConfig({ irisHome: dir, fixtureMode: true });
  await ensureIrisDirectories(config);
  const store = new FileSqliteSessionStore(config);
  await store.initialize();
  const executeHostCli = vi.fn(() =>
    Promise.resolve({
      ok: true,
      exitCode: 0,
      stdout: "ok\n",
      stderr: "",
    }),
  );
  const broker = new ApprovalBroker({
    config,
    store,
    executeHostCli,
    isAutonomousCall:
      options.isAutonomousCall ?? (() => options.isAutonomous === true),
  });
  return { store, broker, executeHostCli };
}

export async function cleanupTempDirs(tempDirs: string[]): Promise<void> {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
}

export function waitForPendingApprovals(
  broker: ApprovalBroker,
  expectedCount = 1,
): Promise<ApprovalRequest[]> {
  return vi.waitFor(
    async () => {
      const pending = await broker.listPendingApprovals();
      if (pending.length !== expectedCount) {
        throw new Error(
          `Expected ${String(expectedCount)} pending approval(s), got ${String(pending.length)}`,
        );
      }
      return pending;
    },
    { timeout: 3000, interval: 10 },
  );
}
