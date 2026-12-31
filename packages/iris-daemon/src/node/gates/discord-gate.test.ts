import { afterEach, describe, expect, it } from "vitest";
import { classifyDiscordCliArgs } from "#src/node/gates/discord-gate.ts";
import {
  cleanupTempDirs,
  createGateBrokerHarness,
  waitForTask,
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
      ["daemon", "start", "--as", "me"],
      ["dms", "--as", "me", "--json"],
      ["saved", "--as", "me"],
      ["search", "crystals", "--guild", "999000", "--as", "storm"],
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

  it("gates send, slash, voice join/leave, daemon stop, and unknown commands", () => {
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
        `Send Discord message as toolkit's default bot identity to channel 123456789: ${"x".repeat(120)}`,
      );
      expect(sendRes.descriptor.details).toMatchObject({
        action: "send",
        channelId: "123456789",
        identity: "bot",
        truncated: true,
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
        "Run Discord slash command /status as toolkit's default Discord identity in channel 111",
      );
      expect(slashRes.descriptor.details).toMatchObject({
        action: "slash",
        channelId: "111",
        botId: "222",
        command: "status",
        commandArgs: ["server:tsmc"],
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
      });
    }

    const leaveRes = classifyDiscordCliArgs(["voice", "leave"]);
    expect(leaveRes.decision).toBe("require_approval");
    if (leaveRes.decision === "require_approval") {
      expect(leaveRes.descriptor.scopeKey).toBe("discord:voice");
      expect(leaveRes.descriptor.risk).toBe("medium");
      expect(leaveRes.descriptor.details).toMatchObject({
        action: "voice_leave",
      });
    }

    const stopRes = classifyDiscordCliArgs(["daemon", "stop"]);
    expect(stopRes.decision).toBe("require_approval");
    if (stopRes.decision === "require_approval") {
      expect(stopRes.descriptor.risk).toBe("high");
      expect(stopRes.descriptor.onceOnly).toBe(true);
    }

    const unknownRes = classifyDiscordCliArgs(["ban", "user123"]);
    expect(unknownRes.decision).toBe("require_approval");
    if (unknownRes.decision === "require_approval") {
      expect(unknownRes.descriptor.risk).toBe("high");
      expect(unknownRes.descriptor.onceOnly).toBe(true);
    }
  });
});

function describeSend(args: readonly string[]) {
  const outcome = classifyDiscordCliArgs(args);
  if (outcome.decision !== "require_approval") {
    throw new Error(`Expected an approval, got ${outcome.decision}`);
  }
  return outcome.descriptor;
}

describe("named Discord identities", () => {
  it("scopes the chat grant to one identity and names it, the channel and the message", () => {
    const storm = describeSend(["send", "555", "Event tonight", "--as=storm"]);
    const me = describeSend(["send", "--as", "me", "555", "See you there"]);
    expect(storm.scopeKey).toBe("discord:write:storm");
    expect(me.scopeKey).toBe("discord:write:me");
    expect(storm.summary).toBe(
      "Send Discord message as The Storm's bot (storm) to channel 555: Event tonight",
    );
    expect(me.summary).toBe(
      "Send Discord message as Jerred's own account (me) to channel 555: See you there",
    );
    expect([storm.onceOnly, me.onceOnly]).toEqual([false, false]);
    expect(me.details).toMatchObject({
      identity: "me",
      channelId: "555",
      messagePreview: "See you there",
    });
  });

  it("reads the identity toolkit will act on, not a decoy", () => {
    expect(
      describeSend(["send", "555", "hi", "--as", "storm", "--as", "me"])
        .scopeKey,
    ).toBe("discord:write:me");
    // After `--` the flag is message text, so toolkit uses its default identity.
    const escaped = describeSend(["send", "555", "--", "hi", "--as", "storm"]);
    expect(escaped.onceOnly).toBe(true);
    expect(escaped.details).toMatchObject({
      identity: "default",
      messagePreview: "hi --as storm",
    });
  });

  it("asks before sending text that looks like a help flag", () => {
    expect(
      describeSend(["send", "--as", "me", "555", "--", "-h"]).details,
    ).toMatchObject({ messagePreview: "-h" });
  });

  it.each([
    [["send", "general", "hi", "--as", "me"]],
    [["send", "555", "hi", "--as", "someone"]],
    [["send", "555", "hi", "--unknown"]],
  ])("denies a send toolkit would reject %#", (args) => {
    expect(classifyDiscordCliArgs(args)).toMatchObject({ decision: "deny" });
  });

  it.each([
    [["send", "555", "!ban example", "--as", "me"]],
    [["slash", "555", "777", "ban", "example", "--as", "me"]],
    [["delete", "555", "888", "--as", "storm"]],
  ])("keeps moderation and other actions outside the grant %#", (args) => {
    const descriptor = describeSend(args);
    expect(descriptor.onceOnly).toBe(true);
    expect(descriptor.scopeKey).not.toContain("discord:write:");
  });

  it("asks once per chat and identity, and still blocks heartbeats", async () => {
    let isAutonomous = false;
    const { store, broker, executeHostCli, vault } =
      await createGateBrokerHarness("iris-discord-gate-", tempDirs, {
        isAutonomousCall: () => isAutonomous,
      });
    let sequence = 0;
    const send = (as: string, channel: string, sessionId = "topic-a") => {
      sequence += 1;
      return broker.handleBrokerRequest({
        action: "host_cli",
        sessionId,
        idempotencyKey: `named-${String(sequence)}`,
        tool: "discord",
        args: ["send", channel, "Hello", "--as", as],
      });
    };

    const first = send("storm", "555");
    vault.approve(await waitForTask(broker), "chat");
    await expect(first).resolves.toMatchObject({ ok: true });
    expect(await vault.client.listPermissions()).toMatchObject([
      {
        chatId: "topic-a",
        label: "Discord messages as The Storm's bot (storm)",
      },
    ]);
    await expect(send("storm", "556")).resolves.toMatchObject({
      decision: "approve_chat",
    });

    for (const pendingSend of [
      () => send("me", "555"),
      () => send("storm", "555", "topic-b"),
    ]) {
      const response = pendingSend();
      vault.deny(await waitForTask(broker));
      await expect(response).resolves.toMatchObject({ ok: false });
    }

    isAutonomous = true;
    await expect(send("storm", "555")).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("autonomous heartbeat"),
    });
    expect(executeHostCli).toHaveBeenCalledTimes(2);
    store.close();
  });

  it("keeps an approval for every chat to its own account", async () => {
    const { store, broker, vault } = await makeStoreAndBroker();
    const send = (as: string, sessionId: string) =>
      broker.handleBrokerRequest({
        action: "host_cli",
        sessionId,
        idempotencyKey: `${as}-${sessionId}`,
        tool: "discord",
        args: ["send", "555", "Hello", "--as", as],
      });
    const first = send("storm", "topic-a");
    vault.approve(await waitForTask(broker), "always");
    expect(await first).toMatchObject({ ok: true, decision: "always_allow" });
    expect(await send("storm", "topic-b")).toMatchObject({
      decision: "always_allow",
    });

    const asJerred = send("me", "topic-a");
    vault.deny(await waitForTask(broker));
    expect(await asJerred).toMatchObject({ ok: false, decision: "deny" });
    store.close();
  });
});

describe("ApprovalBroker Discord gating", () => {
  it("asks every time for the default identity, whatever is chosen", async () => {
    const { store, broker, executeHostCli, vault } = await makeStoreAndBroker();
    const send = (text: string) =>
      broker.handleBrokerRequest({
        action: "host_cli",
        sessionId: "home",
        idempotencyKey: text,
        tool: "discord",
        args: ["send", "555", text],
      });
    const first = send("Server maintenance in 10m");
    const task = await waitForTask(broker);
    expect(task.durations).toEqual(["once"]);
    vault.approve(task, "always");
    expect(await first).toMatchObject({ ok: true });
    expect(await vault.client.listPermissions()).toEqual([]);

    const second = send("Maintenance complete");
    vault.deny(await waitForTask(broker));
    expect(await second).toMatchObject({ ok: false, decision: "deny" });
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
