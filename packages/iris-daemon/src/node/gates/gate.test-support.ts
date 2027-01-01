import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  PermissionDuration,
  PermissionTask,
  TaskChoice,
} from "@shepherdjerred/iris-protocol/permissions";
import { vi } from "vitest";
import { ensureIrisDirectories, loadDaemonConfig } from "#src/config/paths.ts";
import { ApprovalBroker } from "#src/node/approval-broker.ts";
import type { HostCliRequest } from "#src/node/gates/gate-helpers.ts";
import {
  createPermissionVault,
  type VaultSend,
} from "#src/node/permissions/vault-client.ts";
import { FileSqliteSessionStore } from "#src/store/session-store.ts";
import type { GuardInstaller } from "#src/vault/guard-release.ts";
import { createRequestSocketApp } from "#src/vault/routes-sockets.ts";
import { VaultStore } from "#src/vault/store.ts";

const BROKER_TOKEN = "synthetic-broker-token";

/**
 * The daemon's vault client talking to the vault's own routes and store, in
 * memory. `approve` stands in for the passkey check, which the vault's tests
 * cover with real signatures.
 */
export async function createTestVault(dir: string, guard?: GuardInstaller) {
  const store = await VaultStore.open(":memory:", randomBytes(32));
  const app = createRequestSocketApp({
    store,
    ...(guard === undefined ? {} : { guard }),
    brokerToken: BROKER_TOKEN,
    publicBaseUrl: "https://iris.example.com",
    webauthn: {
      rpID: "iris.example.com",
      rpName: "Iris",
      expectedOrigin: "https://iris.example.com",
      operatorLogin: "jerred@example.com",
    },
  });
  const vaultBrokerTokenPath = path.join(dir, "vault-broker-token");
  await writeFile(vaultBrokerTokenPath, BROKER_TOKEN);
  const send: VaultSend = (url, init) =>
    Promise.resolve(app.request(url, init));
  const client = createPermissionVault(
    { vaultBrokerTokenPath, vaultRequestSocketPath: "unused" },
    send,
  );
  return {
    send,
    vaultBrokerTokenPath,
    client,
    store,
    approve: (
      task: PermissionTask,
      duration: PermissionDuration = "once",
      fills: TaskChoice["fills"] = {},
    ) => store.permissions.approveTask(task.id, { duration, fills }),
    deny: (task: PermissionTask) => store.permissions.denyTask(task.id),
  };
}

type BrokerOptions = Omit<
  ConstructorParameters<typeof ApprovalBroker>[0],
  "config" | "store" | "permissionVault"
>;

/** A broker over a temporary Iris home and its own vault. */
export async function createTestBroker(
  irisHome: string,
  options: BrokerOptions = {},
  guard?: GuardInstaller,
) {
  const config = await loadDaemonConfig({ irisHome, fixtureMode: true });
  await ensureIrisDirectories(config);
  const store = new FileSqliteSessionStore(config);
  await store.initialize();
  const vault = await createTestVault(irisHome, guard);
  const broker = new ApprovalBroker({
    config,
    store,
    permissionVault: vault.client,
    ...options,
  });
  return { config, store, broker, vault };
}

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
  const executeHostCli = vi.fn((_req: HostCliRequest) =>
    Promise.resolve({
      ok: true,
      exitCode: 0,
      stdout: "ok\n",
      stderr: "",
    }),
  );
  const { store, broker, vault } = await createTestBroker(dir, {
    executeHostCli,
    isAutonomousCall:
      options.isAutonomousCall ?? (() => options.isAutonomous === true),
  });
  return { store, broker, executeHostCli, vault };
}

export async function cleanupTempDirs(tempDirs: string[]): Promise<void> {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
}

/** Waits for Iris to ask, and returns the one thing it asks for. */
export function waitForTask(broker: ApprovalBroker): Promise<PermissionTask> {
  return vi.waitFor(
    async () => {
      const [task, ...others] = await broker.permissions.listPendingTasks();
      if (task === undefined || others.length > 0) {
        throw new Error("Expected exactly one approval to be waiting");
      }
      return task;
    },
    { timeout: 3000, interval: 10 },
  );
}
