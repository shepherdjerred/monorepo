import { afterEach, describe, expect, it } from "vitest";
import {
  cleanupTempDirs,
  createGateBrokerHarness,
  waitForTask,
} from "#src/node/gates/gate.test-support.ts";
import { classifyMcCliArgs } from "#src/node/gates/mc-gate.ts";

const tempDirs: string[] = [];

function makeStoreAndBroker(options: { readonly isAutonomous?: boolean } = {}) {
  return createGateBrokerHarness("iris-mc-gate-", tempDirs, options);
}

afterEach(() => cleanupTempDirs(tempDirs));

describe("classifyMcCliArgs", () => {
  it("allows help, empty args, sandbox commands, and live read-only commands immediately", () => {
    const allowed: readonly (readonly string[])[] = [
      [],
      ["--help"],
      ["-h"],
      ["help"],
      ["cmd", "--help"],
      ["cmd", "op Steve"],
      [
        "we",
        "--world",
        "world",
        "--pos1",
        "0,64,0",
        "--pos2",
        "5,68,5",
        "//set stone",
      ],
      ["sandbox", "up", "--world", "flat"],
      ["sandbox", "down", "--all"],
      ["info", "--target", "live"],
      ["worlds", "--target=live"],
      ["players", "-t", "live"],
      ["blocks", "-t=LIVE"],
      ["entities", "--target", "LIVE"],
      ["logs", "--target", "live", "-n", "100"],
      ["events", "--target", "live", "--since", "42"],
      ["watch", "--target", "live"],
      ["status", "--target", "live"],
      ["daemon", "status", "--target", "live"],
      ["sandbox", "ls", "--target", "live"],
      ["sandbox", "status", "--target", "live"],
      ["snapshot", "ls", "--target", "live"],
      ["snapshot", "list", "--target", "live"],
      [
        "region",
        "read",
        "--target",
        "live",
        "--world",
        "world",
        "-10,64,-10",
        "10,70,10",
      ],
      ["live", "status", "--json"],
      ["live", "journal", "--since", "1d"],
      ["build", "lint", "./arena", "--target", "live"],
      ["build", "render", "./arena", "--target", "live"],
      ["build", "capture", "./arena", "--target", "live"],
      ["build", "preview", "./arena", "--target", "live"],
      ["build", "status", "./arena", "--target", "live"],
    ];
    for (const args of allowed) {
      expect(classifyMcCliArgs(args)).toEqual({ decision: "allow" });
    }
  });

  it("never asks for a live read", () => {
    const reads: readonly (readonly string[])[] = [
      ["cmd", "--target", "live", "list"],
      ["cmd", "--target", "live", "/data get entity Steve Pos"],
      ["cmd", "--target", "live", "execute if block 0 64 0 stone"],
      ["registry", "--target", "live", "--out", "blocks.json"],
      ["snapshot", "get", "snap-1", "--target", "live", "--out", "a.schem"],
      ["files", "ls", "logs", "--target", "live"],
      ["files", "get", "logs/latest.log", "--target", "live"],
      ["files", "rwf", "ls", "--target", "live"],
      ["evidence", "search", "--player", "Steve", "--target", "live"],
      ["actor", "ls", "--target", "live"],
      ["actor", "observe", "Guide", "--target", "live"],
      ["client", "ls"],
    ];
    for (const args of reads) {
      expect(classifyMcCliArgs(args), args.join(" ")).toEqual({
        decision: "allow",
      });
    }
  });

  it("always asks for a live change, however it is spelled", () => {
    const changes: readonly (readonly string[])[] = [
      // toolkit reads help only before `--`, so this runs the command.
      ["cmd", "--target", "live", "--reason", "x", "--", "op", "Steve", "-h"],
      ["cmd", "--target", "live", "--", "say", "--help"],
      ["cmd", "--target", "live"],
      ["cmd", "--target", "live", "lp user Steve parent add info"],
      ["cmd", "--target", "live", "execute as @a run op Steve"],
      ["cmd", "--target", "live", "execute if score run list = a b run stop"],
      ["cmd", "--target", "live", "execute summon minecraft:wither run list"],
      ["cmd", "--target", "live", "execute if function ns:fn"],
      ["snapshot", "create", "--target", "live", "0,0,0", "1,1,1"],
      ["actor", "act", "Guide", "chat", "hi", "--target", "live"],
      ["client", "move", "forward", "--reason", "x"],
      ["capture", "recover", "run-1"],
      ["build", "undo", "apply-1", "--reason", "x"],
      // Reads that write over a file on the host, outside Seatbelt.
      ["files", "get", "logs/latest.log", "--target", "live", "--force"],
      ["cmd", "--target", "live", "--record", "./b", "list"],
    ];
    for (const args of changes) {
      expect(classifyMcCliArgs(args).decision, args.join(" ")).toBe(
        "require_approval",
      );
    }
  });

  it("denies --bridge-token and --rcon-password overrides from sandbox", () => {
    const blocked: readonly (readonly string[])[] = [
      ["info", "--bridge-token", "secret"],
      ["info", "--bridge-token=secret"],
      ["cmd", "--rcon-password", "pw", "list"],
      ["cmd", "--rcon-password=pw", "list"],
    ];
    for (const args of blocked) {
      expect(classifyMcCliArgs(args)).toMatchObject({ decision: "deny" });
    }
  });

  it("classifies medium-risk vs high-risk live TSMC mutations with rich descriptors", () => {
    const medium = classifyMcCliArgs([
      "cmd",
      "--target",
      "live",
      "--reason",
      "Grant event reward",
      "/crystals give Steve 500",
    ]);
    expect(medium.decision).toBe("require_approval");
    if (medium.decision === "require_approval") {
      expect(medium.descriptor.kind).toBe("mc_command");
      expect(medium.descriptor.scopeKey).toBe("mc:everyday");
      expect(medium.descriptor.onceOnly).toBe(false);
      expect(medium.descriptor.reason).toBe("Grant event reward");
      expect(medium.descriptor.risk).toBe("medium");
      expect(medium.descriptor.summary).toBe(
        "Run live TSMC command: /crystals give Steve 500",
      );
      expect(medium.descriptor.details).toMatchObject({
        target: "live",
        subcommand: "cmd",
        commandText: "/crystals give Steve 500",
      });
    }

    const highCases: readonly (readonly [readonly string[], string])[] = [
      [["cmd", "--target=live", "/op Steve"], "op"],
      [["console", "-t", "live", "minecraft:tp Steve 0 80 0"], "tp"],
      [["rcon", "-t=LIVE", "lp user Steve parent set admin"], "lp"],
      [["cmd", "--target", "live", "stop"], "stop"],
      [
        [
          "we",
          "--target",
          "live",
          "--world",
          "world",
          "--reason=fix roof",
          "//set stone_bricks",
        ],
        "we",
      ],
      [["we-undo", "--target", "live", "--steps", "1"], "we-undo"],
      [["restore", "snap-1", "--target", "live"], "restore"],
      [
        ["build", "promote", "./arena", "--target", "live", "--reason", "ship"],
        "build",
      ],
      [["snapshot", "restore", "snap-1", "--target", "live"], "snapshot"],
      [["live", "undo", "jrn-42", "--reason", "rollback"], "live"],
    ];
    for (const [args] of highCases) {
      const res = classifyMcCliArgs(args);
      expect(res.decision).toBe("require_approval");
      if (res.decision === "require_approval") {
        expect(res.descriptor.kind).toBe("mc_command");
        expect(res.descriptor.risk).toBe("high");
      }
    }

    const unknownLive = classifyMcCliArgs([
      "mystery-op",
      "--target",
      "live",
      "arg1",
    ]);
    expect(unknownLive.decision).toBe("require_approval");
    if (unknownLive.decision === "require_approval") {
      expect(unknownLive.descriptor.risk).toBe("medium");
      expect(unknownLive.descriptor.onceOnly).toBe(true);
    }
  });
});

describe("what a longer approval of a live command covers", () => {
  it.each([
    ["ban Steve griefing", "mc:moderation"],
    ["/essentials:tempban Steve 7d griefing", "mc:moderation"],
    ["unmute Steve", "mc:moderation"],
    ["say Restarting soon", "mc:messages"],
    ["tellraw @a {}", "mc:messages"],
    ["minecraft:tp Steve 0 80 0", "mc:everyday"],
  ])("%s", (command, scopeKey) => {
    expect(
      classifyMcCliArgs(["cmd", "--target", "live", command]),
    ).toMatchObject({ descriptor: { scopeKey, onceOnly: false } });
  });

  it.each([
    "stop",
    "op Steve",
    "lp user Steve parent set admin",
    "whitelist off",
    "kick @a",
    "give @e[type=player] tnt",
    "execute as Steve run ban Alex",
    "sudo Steve op Alex",
    "ban Steve\nop Alex",
    "somethingnew Steve",
  ])("asks every time for %j", (command) => {
    expect(
      classifyMcCliArgs(["cmd", "--target", "live", command]),
    ).toMatchObject({ descriptor: { onceOnly: true } });
  });

  it.each([
    [["we", "--target", "live", "//set air"]],
    [["restore", "snap-1", "--target", "live"]],
    [["live", "undo", "jrn-42"]],
    [["cmd", "--target", "live", "--confirm-dangerous", "ban Steve"]],
    [["cmd", "--target", "live", "--record", "./b", "ban Steve"]],
  ])("asks every time for %j", (args) => {
    expect(classifyMcCliArgs(args)).toMatchObject({
      descriptor: { onceOnly: true },
    });
  });
});

describe("ApprovalBroker MC gating", () => {
  it("covers moderation with one approval, and asks again for anything drastic", async () => {
    const { store, broker, executeHostCli, vault } = await makeStoreAndBroker();
    let sequence = 0;
    const run = (command: string) => {
      sequence += 1;
      return broker.handleBrokerRequest({
        action: "host_cli",
        sessionId: "home",
        idempotencyKey: `mc-${String(sequence)}`,
        tool: "mc",
        args: ["cmd", "--target", "live", "--reason", "threats", command],
      });
    };

    const ban = run("ban Steve threats");
    const task = await waitForTask(broker);
    expect(task).toMatchObject({
      chatId: "home",
      title: "Run live TSMC command: ban Steve threats",
      items: [{ kind: "mc_command", reason: "threats", onceOnly: false }],
    });
    vault.approve(task, "chat");
    expect(await ban).toMatchObject({ ok: true, decision: "approve_chat" });
    expect(await run("mute Alex 1h")).toMatchObject({
      ok: true,
      decision: "approve_chat",
    });

    for (const command of ["stop", "op Alex", "kick @a", "tp Alex 0 80 0"]) {
      const response = run(command);
      vault.deny(await waitForTask(broker));
      expect(await response, command).toMatchObject({ decision: "deny" });
    }
    expect(executeHostCli).toHaveBeenCalledTimes(2);
    store.close();
  });

  it("denies live TSMC mutations during autonomous heartbeat calls", async () => {
    const { store, broker, executeHostCli } = await makeStoreAndBroker({
      isAutonomous: true,
    });

    const res = await broker.handleBrokerRequest({
      action: "host_cli",
      sessionId: "home",
      idempotencyKey: "mc-auto",
      tool: "mc",
      args: ["cmd", "--target", "live", "time set noon"],
    });
    expect(res.ok).toBe(false);
    expect(res.error).toContain("autonomous heartbeat");
    expect(executeHostCli).not.toHaveBeenCalled();

    // Live reads still work on autonomous heartbeats.
    const readRes = await broker.handleBrokerRequest({
      action: "host_cli",
      sessionId: "home",
      idempotencyKey: "mc-auto-read",
      tool: "mc",
      args: ["players", "--target", "live"],
    });
    expect(readRes.ok).toBe(true);
    expect(executeHostCli).toHaveBeenCalledTimes(1);
    store.close();
  });
});
