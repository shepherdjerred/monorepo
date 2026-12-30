import { afterEach, describe, expect, it } from "vitest";
import { classifyDiscordCliArgs } from "#src/node/gates/discord-gate.ts";
import {
  cleanupTempDirs,
  createGateBrokerHarness,
  waitForPendingApprovals,
} from "#src/node/gates/gate.test-support.ts";

const tempDirs: string[] = [];

function makeStoreAndBroker(options: { readonly isAutonomous?: boolean } = {}) {
  return createGateBrokerHarness("iris-discord-gate-", tempDirs, options);
}

afterEach(() => cleanupTempDirs(tempDirs));

describe("classifyDiscordCliArgs", () => {
  it("allows read-only subcommands, voice states, daemon status/start, and help", () => {
    const allowed: readonly (readonly string[])[] = [
      [],
      ["--help"],
      ["-h"],
      ["help"],
      ["send", "--help"],
      ["whoami"],
      ["guilds", "--json"],
      ["channels", "999000", "--json"],
      ["read", "123456", "-n", "25", "--json"],
      ["wait", "123456", "--contains", "ready", "--timeout", "15"],
      ["voice", "states", "999000", "--json"],
      ["daemon", "status", "--json"],
      ["daemon", "start", "--ttl", "4h"],
    ];
    for (const args of allowed) {
      expect(classifyDiscordCliArgs(args)).toEqual({ decision: "allow" });
    }
  });

  it("denies hidden serve subcommand and --password-login flag", () => {
    expect(classifyDiscordCliArgs(["serve"])).toMatchObject({
      decision: "deny",
    });
    expect(classifyDiscordCliArgs(["serve", "--user-only"])).toMatchObject({
      decision: "deny",
    });
    expect(
      classifyDiscordCliArgs(["daemon", "start", "--password-login"]),
    ).toMatchObject({ decision: "deny" });
    expect(
      classifyDiscordCliArgs(["daemon", "start", "--password-login=true"]),
    ).toMatchObject({ decision: "deny" });
  });

  it("gates send, slash, voice join/leave, daemon stop, and unknown commands with allowTimedGrant=false", () => {
    const longMsg = "x".repeat(1600);
    const sendRes = classifyDiscordCliArgs([
      "send",
      "123456789",
      longMsg,
      "--as",
      "bot",
    ]);
    expect(sendRes.decision).toBe("require_approval");
    if (sendRes.decision === "require_approval") {
      expect(sendRes.descriptor.kind).toBe("discord_write");
      expect(sendRes.descriptor.scopeKey).toBe("discord:send:123456789");
      expect(sendRes.descriptor.risk).toBe("high");
      expect(sendRes.descriptor.summary).toBe(
        "Send Discord message to channel 123456789",
      );
      expect(sendRes.descriptor.details).toMatchObject({
        action: "send",
        channelId: "123456789",
        identity: "bot",
        truncated: true,
        allowTimedGrant: false,
        risk: "high",
      });
      expect(String(sendRes.descriptor.details["messagePreview"]).length).toBe(
        1500,
      );
    }

    const slashRes = classifyDiscordCliArgs([
      "slash",
      "111",
      "222",
      "status",
      "server:tsmc",
      "--json",
    ]);
    expect(slashRes.decision).toBe("require_approval");
    if (slashRes.decision === "require_approval") {
      expect(slashRes.descriptor.kind).toBe("discord_write");
      expect(slashRes.descriptor.scopeKey).toBe("discord:slash:111:status");
      expect(slashRes.descriptor.risk).toBe("high");
      expect(slashRes.descriptor.summary).toBe(
        "Run Discord slash command /status in channel 111",
      );
      expect(slashRes.descriptor.details).toMatchObject({
        action: "slash",
        channelId: "111",
        botId: "222",
        command: "status",
        commandArgs: ["server:tsmc"],
        allowTimedGrant: false,
        risk: "high",
      });
    }

    const joinRes = classifyDiscordCliArgs(["voice", "join", "777"]);
    expect(joinRes.decision).toBe("require_approval");
    if (joinRes.decision === "require_approval") {
      expect(joinRes.descriptor.scopeKey).toBe("discord:voice");
      expect(joinRes.descriptor.risk).toBe("medium");
      expect(joinRes.descriptor.details).toMatchObject({
        action: "voice_join",
        channelId: "777",
        allowTimedGrant: false,
        risk: "medium",
      });
    }

    const leaveRes = classifyDiscordCliArgs(["voice", "leave"]);
    expect(leaveRes.decision).toBe("require_approval");
    if (leaveRes.decision === "require_approval") {
      expect(leaveRes.descriptor.scopeKey).toBe("discord:voice");
      expect(leaveRes.descriptor.risk).toBe("medium");
      expect(leaveRes.descriptor.details).toMatchObject({
        action: "voice_leave",
        allowTimedGrant: false,
        risk: "medium",
      });
    }

    const stopRes = classifyDiscordCliArgs(["daemon", "stop"]);
    expect(stopRes.decision).toBe("require_approval");
    if (stopRes.decision === "require_approval") {
      expect(stopRes.descriptor.risk).toBe("high");
      expect(stopRes.descriptor.details["allowTimedGrant"]).toBe(false);
    }

    const unknownRes = classifyDiscordCliArgs(["ban", "user123"]);
    expect(unknownRes.decision).toBe("require_approval");
    if (unknownRes.decision === "require_approval") {
      expect(unknownRes.descriptor.risk).toBe("high");
      expect(unknownRes.descriptor.details["allowTimedGrant"]).toBe(false);
    }
  });
});

describe("ApprovalBroker Discord gating", () => {
  it("requires per-action approval and never creates reusable timed/chat rules", async () => {
    const { store, broker, executeHostCli } = await makeStoreAndBroker();

    const p1 = broker.handleBrokerRequest({
      action: "host_cli",
      sessionId: "home",
      idempotencyKey: "disc-1",
      tool: "discord",
      args: ["send", "555", "Server maintenance in 10m"],
    });
    const pending1 = await waitForPendingApprovals(broker);
    expect(pending1).toHaveLength(1);
    expect(pending1[0]?.kind).toBe("discord_write");
    expect(pending1[0]?.risk).toBe("high");

    await broker.resolveApproval(pending1[0]?.id ?? "", "approve_chat");
    const r1 = await p1;
    expect(r1.ok).toBe(true);
    expect(store.approvals.listPolicyRules()).toHaveLength(0);

    // Second send to same channel must still pause for approval.
    const p2 = broker.handleBrokerRequest({
      action: "host_cli",
      sessionId: "home",
      idempotencyKey: "disc-2",
      tool: "discord",
      args: ["send", "555", "Maintenance complete"],
    });
    const pending2 = await waitForPendingApprovals(broker);
    expect(pending2).toHaveLength(1);
    await broker.resolveApproval(pending2[0]?.id ?? "", "deny");
    const r2 = await p2;
    expect(r2.ok).toBe(false);
    expect(r2.decision).toBe("deny");
    expect(executeHostCli).toHaveBeenCalledTimes(1);
    store.close();
  });

  it("denies Discord writes during autonomous heartbeat calls", async () => {
    const { store, broker, executeHostCli } = await makeStoreAndBroker({
      isAutonomous: true,
    });

    const res = await broker.handleBrokerRequest({
      action: "host_cli",
      sessionId: "home",
      idempotencyKey: "disc-auto",
      tool: "discord",
      args: ["send", "555", "Hello from heartbeat"],
    });
    expect(res.ok).toBe(false);
    expect(res.error).toContain("autonomous heartbeat");
    expect(executeHostCli).not.toHaveBeenCalled();
    store.close();
  });
});
