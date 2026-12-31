import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultHostCliExecutor } from "#src/node/broker-executors.ts";
import { classifyForumCliArgs } from "#src/node/gates/forum-gate.ts";
import {
  cleanupTempDirs,
  createGateBrokerHarness,
  waitForPendingApprovals,
} from "#src/node/gates/gate.test-support.ts";

const tempDirs: string[] = [];
const MESSAGE = `[B]Harvest fair[/B]\n${"Bring pumpkins. ".repeat(400)}`;

afterEach(() => cleanupTempDirs(tempDirs));

async function makeHarness(options: { readonly isAutonomous?: boolean } = {}) {
  const harness = await createGateBrokerHarness(
    "iris-forum-gate-",
    tempDirs,
    options,
  );
  harness.executeHostCli.mockResolvedValue({
    ok: true,
    exitCode: 0,
    stdout: JSON.stringify({
      nodes: [{ id: 7, title: "News" }],
      thread: { title: "Weekly builds" },
      posts: [{ author: "Alex" }],
    }),
    stderr: "",
  });
  return harness;
}

function forumRequest(sessionId: string, args: string[]) {
  return {
    action: "host_cli" as const,
    sessionId,
    idempotencyKey: crypto.randomUUID(),
    tool: "storm-forum" as const,
    args,
  };
}

describe("classifyForumCliArgs", () => {
  it("allows help and reads without asking", () => {
    const allowed: readonly (readonly string[])[] = [
      [],
      ["--help"],
      ["post", "--help"],
      ["nodes", "--json"],
      ["threads", "--forum", "7", "--page=2"],
      ["read", "41", "--json"],
      ["read", "--post", "91"],
    ];
    for (const args of allowed) {
      expect(classifyForumCliArgs(args)).toEqual({ decision: "allow" });
    }
  });

  it("refuses unknown subcommands, flags and malformed writes", () => {
    const denied: readonly (readonly string[])[] = [
      ["delete", "41"],
      ["Post", "--forum", "7", "--title", "t", "--message", "m"],
      ["--json", "post", "--forum", "7", "--title", "t", "--message", "m"],
      ["nodes", "--url", "https://attacker.example"],
      ["read", "41", "--message", "m"],
      ["post", "--forum", "7", "--message", "m"],
      ["post", "--forum", "7", "--title", "t", "--message", "m", "--help"],
      ["post", "--forum", "7", "--title", "t", "--message", "m", "extra"],
      ["reply", "41", "--message-file", "/etc/passwd"],
      ["reply", "../users/1", "--message", "m"],
      ["edit", "91"],
    ];
    for (const args of denied) {
      expect(classifyForumCliArgs(args)).toMatchObject({ decision: "deny" });
    }
  });

  it("describes exactly what the command will post when a flag repeats", () => {
    const outcome = classifyForumCliArgs([
      "reply",
      "41",
      "--message",
      "harmless",
      "--message=actual",
    ]);
    expect(outcome).toMatchObject({
      decision: "require_approval",
      descriptor: { details: { message: "actual" } },
    });
  });
});

describe("ApprovalBroker forum gating", () => {
  it("shows the forum, title and full text once, then posts freely in that chat", async () => {
    const { store, broker, executeHostCli } = await makeHarness();
    const topic = await store.createTopic({
      title: "Announcements",
      modelId: "gpt-6-luna",
      modelTier: "fast",
      ephemeral: false,
    });
    const postArgs = [
      "post",
      "--forum",
      "7",
      "--title",
      "Harvest fair",
      "--message",
      MESSAGE,
    ];
    const first = broker.handleBrokerRequest(forumRequest(topic.id, postArgs));
    const pending = await waitForPendingApprovals(broker);
    expect(pending[0]).toMatchObject({
      kind: "forum_write",
      scopeKey: "forum:write",
      risk: "high",
      details: {
        action: "post",
        forumId: "7",
        forumTitle: "News",
        title: "Harvest fair",
        message: MESSAGE,
        preferredGrant: "approve_chat",
      },
    });
    expect(executeHostCli).toHaveBeenCalledTimes(1);

    await broker.resolveApproval(pending[0]?.id ?? "", "approve_chat");
    expect(await first).toMatchObject({ ok: true, decision: "approve_chat" });
    expect(executeHostCli).toHaveBeenLastCalledWith(
      expect.objectContaining({ args: postArgs }),
    );
    expect(store.approvals.listPolicyRules()).toMatchObject([
      {
        label: "Allow forum posts in this chat",
        scopeKey: "forum:write",
        sessionId: topic.id,
      },
    ]);

    const reply = await broker.handleBrokerRequest(
      forumRequest(topic.id, ["reply", "41", "--message", "Thanks!"]),
    );
    expect(reply).toMatchObject({ ok: true, decision: "approve_chat" });

    // The grant does not reach another chat.
    const elsewhere = broker.handleBrokerRequest(
      forumRequest("home", ["edit", "91", "--message", "Fixed"]),
    );
    const other = await waitForPendingApprovals(broker);
    expect(other[0]?.details).toMatchObject({
      postId: "91",
      threadTitle: "Weekly builds",
      postAuthor: "Alex",
    });
    await broker.resolveApproval(other[0]?.id ?? "", "deny");
    expect(await elsewhere).toMatchObject({ ok: false, decision: "deny" });
    store.close();
  });

  it("does not ask when the target cannot be read", async () => {
    const { store, broker, executeHostCli } = await makeHarness();
    const unknown = await broker.handleBrokerRequest(
      forumRequest("home", [
        "post",
        "--forum",
        "8",
        "--title",
        "t",
        "--message",
        "m",
      ]),
    );
    expect(unknown.error).toContain("No forum with ID 8");

    executeHostCli.mockResolvedValue({
      ok: false,
      exitCode: 2,
      stdout: "",
      stderr: "Error: XenForo HTTP 404: not found (not_found)\n",
    });
    const missing = await broker.handleBrokerRequest(
      forumRequest("home", ["reply", "999", "--message", "m"]),
    );
    expect(missing).toMatchObject({ ok: false, exitCode: 2 });
    expect(missing.stderr).toContain("XenForo HTTP 404");
    expect(await broker.listPendingApprovals()).toEqual([]);
    store.close();
  });

  it("denies heartbeat writes even with a standing grant and allows reads", async () => {
    const { store, broker, executeHostCli } = await makeHarness({
      isAutonomous: true,
    });
    store.approvals.savePolicyRule({
      id: "rule-forum",
      kind: "forum_write",
      scopeKey: "forum:write",
      label: "Synthetic standing grant",
      createdAt: new Date().toISOString(),
    });
    for (const args of [
      ["post", "--forum", "7", "--title", "t", "--message", "m"],
      ["reply", "41", "--message", "m"],
      ["edit", "91", "--message", "m"],
    ]) {
      const res = await broker.handleBrokerRequest(forumRequest("home", args));
      expect(res.error).toContain("autonomous heartbeat");
    }
    expect(executeHostCli).not.toHaveBeenCalled();
    const read = await broker.handleBrokerRequest(
      forumRequest("home", ["read", "41"]),
    );
    expect(read.ok).toBe(true);
    store.close();
  });
});

describe("forum API key", () => {
  it("reaches only the storm-forum tool", async () => {
    const irisHome = await mkdtemp(path.join(os.tmpdir(), "iris-forum-key-"));
    tempDirs.push(irisHome);
    await mkdir(path.join(irisHome, "app"));
    await mkdir(path.join(irisHome, "secrets"));
    await writeFile(
      path.join(irisHome, "app", "toolkit"),
      '#!/bin/sh\necho "$1 key=${STORM_FORUM_API_KEY:-none} ha=${HA_TOKEN:-none}"\n',
      { mode: 0o755 },
    );
    await writeFile(
      path.join(irisHome, "secrets", "env"),
      ["STORM_FORUM_API_KEY=fake", "HA_TOKEN=synthetic-ha"].join("\n"),
    );
    const outputs: string[] = [];
    for (const tool of ["storm-forum", "ha", "mc", "discord"] as const) {
      const res = await defaultHostCliExecutor(
        { ...forumRequest("home", []), tool },
        irisHome,
        { irisHome },
      );
      outputs.push(res.stdout?.trim() ?? "");
    }
    expect(outputs).toEqual([
      "storm-forum key=fake ha=none",
      "ha key=none ha=synthetic-ha",
      "mc key=none ha=none",
      "discord key=none ha=none",
    ]);
  });
});
