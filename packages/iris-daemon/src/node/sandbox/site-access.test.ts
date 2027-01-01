import type { PermissionDuration } from "@shepherdjerred/iris-protocol/permissions";
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanupTempDirs,
  createGateBrokerHarness,
  waitForTask,
} from "#src/node/gates/gate.test-support.ts";
import { requestTaskApproval } from "#src/node/permissions/task-request.ts";
import type { EgressDecision } from "#src/node/sandbox/egress-policy.ts";
import { startEgressProxy } from "#src/node/sandbox/egress-proxy.ts";
import { ExecTokenRegistry } from "#src/node/sandbox/exec-tokens.ts";
import { createSiteAccess } from "#src/node/sandbox/site-access.ts";

const SITE = "grafana.example.ts.net";
const tempDirs: string[] = [];
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  await cleanupTempDirs(tempDirs);
});

const decide = (host: string, port: number): Promise<EgressDecision> =>
  Promise.resolve({
    ok: false,
    reason: `${host} needs approval`,
    ...(port === 443 ? { site: { host, addresses: ["127.0.0.1"] } } : {}),
  });

async function setUp() {
  const harness = await createGateBrokerHarness("iris-site-", tempDirs);
  cleanups.push(() => {
    harness.store.close();
  });
  const { broker, vault } = harness;
  const tokens = new ExecTokenRegistry();
  const check = createSiteAccess({
    vault: vault.client,
    tokens,
    isAutonomousCall: (id) => id.startsWith("heartbeat"),
    decide,
  });
  /** A new command, and whether it gets through each time it connects. */
  const command = (sessionId: string, toolCallId = "call") => {
    const { token } = tokens.issue({ sessionId, toolCallId, delegateDepth: 0 });
    const connect = async (host = SITE, port = 443) => {
      const { ok } = await check(host, port, token);
      return ok;
    };
    return { token, connect };
  };
  const ask = (host: string, port?: number) =>
    requestTaskApproval({
      req: {
        action: "approve_task",
        sessionId: "home",
        idempotencyKey: crypto.randomUUID(),
        title: "Read a dashboard",
        items: [{ type: "site", host }],
      },
      isAutonomous: false,
      permissions: broker.permissions,
      gates: {},
      guard: null,
      context: {
        workspaceDir: "/",
        extraAllowedRoots: [],
        execute: () => Promise.reject(new Error("nothing should run")),
      },
      decideSite: () => decide(host, port ?? 443),
    });
  const approve = async (duration: PermissionDuration) => {
    const asked = ask(SITE);
    const task = await waitForTask(broker);
    vault.approve(task, duration);
    await asked;
    return task;
  };
  return { ask, approve, check, command, vault };
}

describe("a homelab site approved for a chat", () => {
  it("opens that site for that chat only", async () => {
    const t = await setUp();
    expect(await t.command("home").connect()).toBe(false);
    const task = await t.approve("chat");
    expect(task.items).toMatchObject([
      { kind: "site_access", scopeLabel: `${SITE} (direct access)` },
    ]);
    const { connect } = t.command("home");
    expect(await connect()).toBe(true);
    expect(await connect("other.example.ts.net")).toBe(false);
    expect(await connect(SITE, 22)).toBe(false);
    expect(await t.command("another-chat").connect()).toBe(false);
  });

  it("lasts for one command when approved once", async () => {
    const t = await setUp();
    const early = t.command("home");
    expect(await early.connect()).toBe(false);
    await t.approve("once");
    expect(
      await Promise.all([early.connect(), early.connect(), early.connect()]),
    ).toEqual([true, true, true]);
    expect(await t.command("home").connect()).toBe(false);
  });

  it("stops a running command once the approval is turned off", async () => {
    const t = await setUp();
    await t.approve("chat");
    const { connect } = t.command("home");
    expect(await connect()).toBe(true);
    for (const { id } of await t.vault.client.listPermissions()) {
      await t.vault.client.revokePermission(id);
    }
    expect(await connect()).toBe(false);
  });

  it("gives nothing to a heartbeat, a made-up token or no token", async () => {
    const t = await setUp();
    await t.approve("always");
    expect(await t.command("home", "heartbeat-1").connect()).toBe(false);
    for (const token of ["made-up", null]) {
      expect(await t.check(SITE, 443, token)).toMatchObject({ ok: false });
    }
    expect(await t.command("home").connect()).toBe(true);
  });

  it("won't ask for a place that can't be allowed", async () => {
    const t = await setUp();
    expect(await t.ask(SITE, 22)).toMatchObject({ ok: false });
    expect(await t.vault.client.listPendingTasks()).toEqual([]);
  });

  it("recognizes the command by the token in its proxy address", async () => {
    const seen: (string | null)[] = [];
    const proxy = await startEgressProxy((_host, _port, token) => {
      seen.push(token);
      return Promise.resolve({ ok: false, reason: "no" });
    });
    cleanups.push(proxy.stop);
    const t = await setUp();
    const { token } = t.command("home");
    const port = String(proxy.port);
    for (const login of [`iris:${token}@`, ""]) {
      await fetch("http://site.example.com/", {
        proxy: `http://${login}127.0.0.1:${port}`,
      });
    }
    expect(seen).toEqual([token, null]);
  });
});
