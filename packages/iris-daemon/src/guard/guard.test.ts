import { mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { HostCliTool } from "@shepherdjerred/iris-protocol/approvals";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGuardApp, type GuardExecutor } from "#src/guard/app.ts";
import { findGuardRefusal } from "#src/guard/policy.ts";
import {
  cleanupTempDirs,
  createTestBroker,
  waitForTask,
} from "#src/node/gates/gate.test-support.ts";
import { findGuard } from "#src/guard/client.ts";
import { useTempDirFactory } from "#src/test-helpers.ts";

const makeTempDir = useTempDirFactory("iris-guard-");
const tempDirs: string[] = [];
const closers: (() => void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) close();
  await cleanupTempDirs(tempDirs);
});

const TOKEN = "synthetic-guard-token";
const LIVE = ["cmd", "--target", "live"];

/** Iris's broker, the guard and the vault, connected as they are on the Mac. */
async function setUp(run?: GuardExecutor) {
  const irisHome = await makeTempDir();
  const workDir = await makeTempDir();
  const execute = vi.fn<GuardExecutor>(
    run ?? (() => Promise.resolve({ ok: true, exitCode: 0, stdout: "ran\n" })),
  );
  const inIris = vi.fn(() => Promise.reject(new Error("must not run in Iris")));
  let isAutonomous = false;
  const harness = await createTestBroker(irisHome, {
    executeHostCli: inIris,
    isAutonomousCall: () => isAutonomous,
    findGuard: () => findGuard(harness.config, send),
  });
  const app = createGuardApp({
    token: TOKEN,
    vault: harness.vault.client,
    execute,
    workDir,
  });
  const send = (url: string, init: BunFetchRequestInit) =>
    Promise.resolve(app.request(url, init));
  closers.push(() => {
    harness.store.close();
  });
  await writeFile(harness.config.guardTokenPath, TOKEN);
  const call = (tool: HostCliTool, args: string[], sessionId = "home") =>
    harness.broker.handleBrokerRequest({
      action: "host_cli",
      sessionId,
      idempotencyKey: crypto.randomUUID(),
      tool,
      args,
    });
  return {
    ...harness,
    send,
    call,
    execute,
    inIris,
    workDir,
    setAutonomous: (value: boolean) => {
      isAutonomous = value;
    },
  };
}

describe("the guard", () => {
  it("runs reads at once, outside Iris, in a folder it then removes", async () => {
    const t = await setUp();
    expect(await t.call("mc", ["logs", "--target", "live"])).toMatchObject({
      ok: true,
      stdout: "ran\n",
    });
    expect(t.inIris).not.toHaveBeenCalled();
    expect(await readdir(t.workDir)).toEqual([]);
  });

  it("asks once for a change, then checks the vault itself", async () => {
    const t = await setUp();
    const ban = t.call("mc", [...LIVE, "ban Steve threats"]);
    const task = await waitForTask(t.broker);
    expect(t.execute).not.toHaveBeenCalled();
    t.vault.approve(task, "chat");
    expect(await ban).toMatchObject({ ok: true, decision: "approve_chat" });
    expect(await t.call("mc", [...LIVE, "ban Alex threats"])).toMatchObject({
      ok: true,
    });
    expect(t.execute).toHaveBeenCalledTimes(2);

    const elsewhere = t.call("mc", [...LIVE, "ban Alex threats"], "chat-b");
    t.vault.deny(await waitForTask(t.broker));
    expect(await elsewhere).toMatchObject({ ok: false, decision: "deny" });
    t.setAutonomous(true);
    expect(await t.call("mc", [...LIVE, "ban Alex x"])).toMatchObject({
      ok: false,
    });
    expect(t.execute).toHaveBeenCalledTimes(2);
  });

  it("accepts a whole task approved ahead of time", async () => {
    const t = await setUp();
    const args = ["send", "123", "hello", "--as", "storm"];
    const asked = t.broker.handleBrokerRequest({
      action: "approve_task",
      sessionId: "home",
      idempotencyKey: "task",
      title: "Say hello",
      items: [{ type: "command", tool: "discord", args, reason: "a greeting" }],
    });
    const task = await waitForTask(t.broker);
    expect(task.items).toMatchObject([{ reason: "a greeting" }]);
    t.vault.approve(task, "once");
    await asked;
    expect(await t.call("discord", args)).toMatchObject({ ok: true });
    const again = t.call("discord", args);
    t.vault.deny(await waitForTask(t.broker));
    expect(await again).toMatchObject({ ok: false });
  });

  it("hands downloads to Iris where the command asked, never over a file", async () => {
    const t = await setUp(async (req, cwd) => {
      const out = req.args[req.args.indexOf("--out") + 1] ?? "";
      await writeFile(path.join(cwd, out), "region");
      await symlink("/etc/passwd", path.join(cwd, "link"));
      return { ok: true, exitCode: 0, stdout: "" };
    });
    await mkdir(path.join(t.config.workspaceDir, "maps"));
    const args = ["region", "read", "--target", "live", "--out", "maps/a.json"];
    expect(await t.call("mc", args)).toMatchObject({ ok: true });
    const maps = path.join(t.config.workspaceDir, "maps");
    expect(await readdir(maps)).toEqual(["a.json"]);
    expect(await readFile(path.join(maps, "a.json"), "utf8")).toBe("region");
    expect(await readdir(t.config.workspaceDir)).not.toContain("link");
    await expect(t.call("mc", args)).rejects.toThrow("EEXIST");
    const outside = args.with(-1, "/tmp/a.json");
    expect(await t.call("mc", outside)).toMatchObject({ ok: false });
  });

  it("refuses a caller without its token", async () => {
    const t = await setUp();
    const res = await t.send("http://guard.local/v1/commands", {
      method: "POST",
      headers: { "x-iris-guard-token": "wrong" },
      body: "{}",
    });
    expect(res.status).toBe(401);
  });
});

describe("commands the guard won't run", () => {
  it.each([
    ["mc", ["playtest", "run", "/Users/x/scenario.ts"]],
    ["mc", ["build", "render", "/Users/x/build.ts"]],
    ["mc", ["capture", "run", "scene.ts"]],
    ["mc", ["client", "start"]],
    ["mc", ["sandbox", "up"]],
    ["mc", ["--json", "playtest", "run", "x.ts"]],
    ["mc", ["cmd", "--record", "/tmp/x", "list"]],
    ["mc", ["region", "read", "--out", "../x"]],
    ["mc", ["region", "read", "--out=/tmp/x"]],
    ["mc", ["snapshot", "get", "a", "--out", ".."]],
    ["discord", ["mint-tokens", "--token-file", "/x"]],
  ] as const)("%s %j", (tool, args) => {
    expect(findGuardRefusal({ tool, args: [...args] })).not.toBeNull();
  });

  it("but everyday ones are fine", () => {
    for (const [tool, args] of [
      ["mc", ["files", "get", "logs/latest.log", "--target", "live"]],
      ["mc", ["cmd", "--target", "live", "ban Steve"]],
      ["discord", ["read", "123", "--as", "me"]],
      ["ha", ["call", "light.turn_on", "--entity", "light.desk"]],
      ["storm-forum", ["read", "1"]],
      ["mc", []],
    ] as const) {
      expect(findGuardRefusal({ tool, args: [...args] })).toBeNull();
    }
  });
});
