import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { TaskRequestItem } from "@shepherdjerred/iris-protocol/approvals";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanupTempDirs,
  createGateBrokerHarness,
  createTestVault,
  waitForTask,
} from "#src/node/gates/gate.test-support.ts";
import { fingerprintRequest } from "#src/node/permissions/action-item.ts";
import { createPermissionVault } from "#src/node/permissions/vault-client.ts";
import { executeVaultBrokerRequest } from "#src/node/vault-broker.ts";
import type { SyncItemInput } from "#src/vault/types.ts";

const tempDirs: string[] = [];
afterEach(() => cleanupTempDirs(tempDirs));

const LOGIN: SyncItemInput = {
  id: "login-shop",
  kind: "login",
  title: "Shop",
  domains: ["shop.example.net"],
  hint: "je***@example.com",
  tags: [],
  opUpdatedAt: "2026-12-26T00:00:00.000Z",
  payload: {
    kind: "login",
    username: "jerred@example.com",
    password: "synthetic",
    urls: ["https://shop.example.net/login"],
  },
};

const ban = (player: string): TaskRequestItem => ({
  type: "command",
  tool: "mc",
  args: ["cmd", "--target", "live", `ban ${player} threats`],
  reason: `${player} threatened someone`,
});

async function makeHarness(isAutonomousCall?: () => boolean) {
  const harness = await createGateBrokerHarness(
    "iris-permissions-",
    tempDirs,
    isAutonomousCall === undefined ? {} : { isAutonomousCall },
  );
  const { broker } = harness;
  return {
    ...harness,
    ask: (items: TaskRequestItem[], sessionId = "home") =>
      broker.handleBrokerRequest({
        action: "approve_task",
        sessionId,
        idempotencyKey: crypto.randomUUID(),
        title: "Ban players for harassment",
        items,
      }),
    mc: (command: string, sessionId = "home") =>
      broker.handleBrokerRequest({
        action: "host_cli",
        sessionId,
        idempotencyKey: crypto.randomUUID(),
        tool: "mc",
        args: ["cmd", "--target", "live", command],
      }),
  };
}

describe("one approval for a whole task", () => {
  it("covers exactly the listed commands, once each", async () => {
    const h = await makeHarness();
    const asked = h.ask([ban("Steve"), ban("Alex")]);
    const task = await waitForTask(h.broker);
    expect(task).toMatchObject({
      title: "Ban players for harassment",
      items: [
        { label: "Run live TSMC command: ban Steve threats" },
        {
          label: "Run live TSMC command: ban Alex threats",
          reason: "Alex threatened someone",
        },
      ],
    });
    h.vault.approve(task, "once");
    expect(await asked).toMatchObject({ ok: true, decision: "approve_once" });
    expect(h.executeHostCli).not.toHaveBeenCalled();

    expect(await h.mc("ban Alex threats")).toMatchObject({ ok: true });
    expect(await h.mc("ban Steve threats")).toMatchObject({ ok: true });
    for (const [command, chat] of [
      ["ban Steve threats", "home"],
      ["ban Sam threats", "home"],
      ["ban Steve threats", "topic-b"],
    ] as const) {
      const response = h.mc(command, chat);
      h.vault.deny(await waitForTask(h.broker));
      expect(await response).toMatchObject({ ok: false });
    }
    expect(h.executeHostCli).toHaveBeenCalledTimes(2);
    h.store.close();
  });

  it("stops counting as waiting before it says it was answered", async () => {
    const h = await makeHarness();
    const waiting: number[] = [];
    const append = h.store.appendEvent.bind(h.store);
    vi.spyOn(h.store, "appendEvent").mockImplementation((event) => {
      waiting.push(h.store.approvals.listPending().length);
      return append(event);
    });
    const asked = h.ask([ban("Steve")]);
    const task = await waitForTask(h.broker);
    await vi.waitFor(() => {
      expect(waiting).toEqual([1]);
    });
    expect(h.store.approvals.listPending()).toMatchObject([
      { id: task.id, sessionId: "home", createdAt: task.createdAt },
    ]);
    h.vault.deny(task);
    await asked;
    expect(waiting).toEqual([1, 0]);
    h.store.close();
  });

  it("doesn't ask for what needs no approval or already has it", async () => {
    const h = await makeHarness();
    const read: TaskRequestItem = {
      type: "command",
      tool: "mc",
      args: ["logs", "--target", "live"],
    };
    expect(await h.ask([read])).toMatchObject({ ok: true });

    const first = h.ask([ban("Steve")]);
    h.vault.approve(await waitForTask(h.broker), "chat");
    await first;
    expect(await h.ask([read, ban("Alex")])).toMatchObject({ ok: true });
    h.store.close();
  });

  it("refuses the whole task when one command can't run at all", async () => {
    const h = await makeHarness();
    const response = await h.ask([
      ban("Steve"),
      { type: "command", tool: "mc", args: ["cmd", "--rcon-password", "x"] },
    ]);
    expect(response).toMatchObject({ ok: false });
    expect(await h.vault.client.listPendingTasks()).toEqual([]);
    h.store.close();
  });

  it("gives a heartbeat nothing, even with an approval for always", async () => {
    let isAutonomous = false;
    const h = await makeHarness(() => isAutonomous);
    const first = h.mc("ban Steve threats");
    h.vault.approve(await waitForTask(h.broker), "always");
    await first;
    isAutonomous = true;
    expect(await h.mc("ban Alex threats")).toMatchObject({ ok: false });
    expect(await h.ask([ban("Alex")])).toMatchObject({ ok: false });
    expect(h.executeHostCli).toHaveBeenCalledTimes(1);
    h.store.close();
  });
});

describe("what the daemon does when it can't be sure", () => {
  it("stops an action whose file changed while the person was reading", async () => {
    const h = await makeHarness();
    const [irisHome = ""] = tempDirs;
    const file = path.join(irisHome, "report.txt");
    await writeFile(file, "what Jerred read");
    const response = h.broker.handleBrokerRequest({
      action: "credential_exec",
      sessionId: "home",
      idempotencyKey: "k-1",
      itemRef: "op://vault/test/token",
      envVar: "MY_TOKEN",
      command: ["/bin/cat", file],
    });
    const task = await waitForTask(h.broker);
    await writeFile(file, "something else");
    h.vault.approve(task);
    expect(await response).toMatchObject({
      ok: false,
      error: expect.stringContaining("changed before it ran"),
    });
    h.store.close();
  });

  it("identifies the same action from any chat, and tells files apart", async () => {
    const { vaultBrokerTokenPath } = await makeVault();
    const dir = path.dirname(vaultBrokerTokenPath);
    await writeFile(path.join(dir, "a.md"), "one");
    const print = (sessionId: string, arg = "--file=a.md") =>
      fingerprintRequest(
        {
          action: "host_cli",
          sessionId,
          idempotencyKey: sessionId,
          tool: "mc",
          args: ["paste", arg],
        },
        dir,
      );
    const before = await print("home");
    expect(await print("topic-b")).toBe(before);
    expect(await print("home", "--file=b.md")).not.toBe(before);
    await writeFile(path.join(dir, "a.md"), "two");
    expect(await print("home")).not.toBe(before);
  });

  it("checks a credential command's files where the command runs", async () => {
    const { vaultBrokerTokenPath } = await makeVault();
    const dir = path.dirname(vaultBrokerTokenPath);
    const cwd = path.join(dir, "scripts");
    await mkdir(cwd);
    const print = (runIn: string) =>
      fingerprintRequest(
        {
          action: "credential_exec",
          sessionId: "home",
          idempotencyKey: "home",
          itemRef: "op://vault/test/token",
          envVar: "MY_TOKEN",
          command: ["python", "script.py"],
          cwd: runIn,
        },
        dir,
      );
    for (const runIn of [cwd, "scripts"]) {
      await writeFile(path.join(cwd, "script.py"), "one");
      const before = await print(runIn);
      await writeFile(path.join(cwd, "script.py"), "two");
      expect(await print(runIn)).not.toBe(before);
    }
  });

  it("refuses, and says why, with no vault or an old one", async () => {
    const { vaultBrokerTokenPath } = await makeVault();
    const old = createPermissionVault(
      { vaultBrokerTokenPath, vaultRequestSocketPath: "unused" },
      () => Promise.resolve(new Response("404 Not Found", { status: 404 })),
    );
    await expect(old.listPermissions()).rejects.toThrow(/too old/u);
    const missing = createPermissionVault({
      vaultBrokerTokenPath: `${vaultBrokerTokenPath}-missing`,
      vaultRequestSocketPath: "unused",
    });
    await expect(missing.listPermissions()).rejects.toThrow(/not set up/u);
  });
});

async function makeVault() {
  const h = await makeHarness();
  h.store.close();
  return createTestVault(tempDirs.at(-1) ?? "");
}

describe("filling in a saved login", () => {
  it("asks once, then fills that site for as long as was chosen", async () => {
    const h = await makeHarness();
    h.vault.store.upsertSyncedItems([LOGIN]);
    let topUrl = "https://shop.example.net/login";
    const fill = (isAutonomous = false) =>
      executeVaultBrokerRequest({
        config: {
          vaultBrokerTokenPath: h.vault.vaultBrokerTokenPath,
          vaultRequestSocketPath: "unused",
        },
        gate: h.broker.permissions,
        isAutonomous,
        send: h.vault.send,
        inspectTab: () =>
          Promise.resolve({ ok: true, sessionId: "browser-1", topUrl }),
        req: {
          action: "vault_request",
          sessionId: "home",
          idempotencyKey: crypto.randomUUID(),
          tabId: "tab-1",
          kind: "login",
          includeIdentity: false,
          reason: "Buy cat litter",
        },
      });
    const choice = { "0": { itemId: LOGIN.id, identityItemId: null } };

    const first = fill();
    const task = await waitForTask(h.broker);
    expect(task).toMatchObject({
      title: "Use a saved login on example.net",
      items: [{ choices: [{ id: LOGIN.id }] }],
    });
    // The page moved to another site before Jerred answered.
    topUrl = "https://attacker.example.org/login";
    h.vault.approve(task, "chat", choice);
    expect(await first).toMatchObject({
      ok: false,
      error: expect.stringContaining("moved away"),
    });

    topUrl = "https://shop.example.net/checkout";
    const filled = await fill();
    expect(filled).toMatchObject({ ok: true });
    expect(filled.stdout).toContain("leaseId");
    expect(await fill(true)).toMatchObject({ ok: false });
    expect(await h.vault.client.listPendingTasks()).toEqual([]);
    expect(h.vault.store.listPendingRequests()).toEqual([]);
    h.store.close();
  });
});
