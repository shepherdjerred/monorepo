import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Content } from "@spectrum-ts/core";
import { describe, expect, test, vi } from "vitest";
import { FreeHandGatewayRunner } from "#src/brain/agent-runner.ts";
import { PhotonBridge } from "#src/channels/photon/photon-bridge.ts";
import {
  isAllowedPhotonSender,
  maskPhoneOrHandle,
  sanitizePhotonError,
} from "#src/channels/photon/photon-config.ts";
import {
  runPhotonSessionTurn,
  type PhotonInboundMessage,
  type PhotonReplySpace,
} from "#src/channels/photon/photon-delivery.ts";
import { formatApprovalPingForImessage } from "#src/channels/photon/photon-format.ts";
import { ensureIrisDirectories, loadDaemonConfig } from "#src/config/paths.ts";
import { ApprovalBroker } from "#src/node/approval-broker.ts";
import { LocalJobsSeatbeltTarget } from "#src/node/seatbelt-target.ts";
import { FileSqliteSessionStore } from "#src/store/session-store.ts";

async function withBridgeFixture(
  run: (ctx: {
    readonly bridge: PhotonBridge;
    readonly store: FileSqliteSessionStore;
    readonly runner: FreeHandGatewayRunner;
    readonly broker: ApprovalBroker;
  }) => Promise<void>,
): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "iris-photon-test-"));
  const config = await loadDaemonConfig({
    irisHome: dir,
    fixtureMode: true,
    photonProjectId: "proj-test",
    photonProjectSecret: "secret-test-value",
    photonOwners: ["+12065550101"],
    irisPublicUrl: "https://jobs.tailnet-1a49.ts.net:8443",
  });
  await ensureIrisDirectories(config);
  const store = new FileSqliteSessionStore(config);
  await store.initialize();
  const target = new LocalJobsSeatbeltTarget(config);
  const runner = new FreeHandGatewayRunner({ config, store, target });
  const broker = new ApprovalBroker({ config, store });
  const bridge = new PhotonBridge({ config, store, runner, broker });
  try {
    await run({ bridge, store, runner, broker });
  } finally {
    await bridge.stop();
    await runner.stop();
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
}

function createFakeSpace() {
  const sent: unknown[] = [];
  let typingStarts = 0;
  let typingStops = 0;
  const space: PhotonReplySpace = {
    id: "dm-jerred",
    type: "dm",
    phone: "+12065550199",
    startTyping: async () => {
      typingStarts += 1;
    },
    stopTyping: async () => {
      typingStops += 1;
    },
    send: async (content) => {
      sent.push(typeof content === "string" ? content : await content.build());
    },
  };
  return {
    space,
    sent,
    getTypingCounts: () => ({ typingStarts, typingStops }),
  };
}

function createFakeMessage(options: {
  readonly id: string;
  readonly senderId?: string;
  readonly direction?: "inbound" | "outbound";
  readonly timestamp?: Date;
  readonly content: Content;
}) {
  let readCalled = false;
  const reactions: string[] = [];
  let unsentReactions = 0;
  const msg: PhotonInboundMessage = {
    id: options.id,
    direction: options.direction ?? "inbound",
    timestamp: options.timestamp ?? new Date(),
    sender:
      options.senderId === undefined
        ? undefined
        : { __platform: "imessage", id: options.senderId },
    content: options.content,
    read: async () => {
      readCalled = true;
    },
    react: async (emoji) => {
      reactions.push(emoji);
      return {
        unsend: async () => {
          unsentReactions += 1;
        },
      };
    },
  };
  return {
    msg,
    getMeta: () => ({ readCalled, reactions, unsentReactions }),
  };
}

describe("photon-config helpers", () => {
  test("normalizes phone numbers, masks handles, and redacts secrets", () => {
    expect(isAllowedPhotonSender("+12065550101", ["+12065550101"])).toBe(true);
    expect(isAllowedPhotonSender("206-555-0101", ["+12065550101"])).toBe(true);
    expect(isAllowedPhotonSender("+12065550199", ["+12065550101"])).toBe(false);
    expect(maskPhoneOrHandle("+12065550199")).toBe("…0199");
    expect(
      sanitizePhotonError(new Error("boom secret-xyz failed"), ["secret-xyz"]),
    ).toBe("boom [REDACTED] failed");
  });

  test("formats approval pings with direct tailnet links", () => {
    const ping = formatApprovalPingForImessage(
      {
        seq: 1,
        eventId: "evt-1",
        sessionId: "topic-abc",
        timestamp: new Date().toISOString(),
        type: "approval_requested",
        approvalId: "apr-1",
        kind: "tracker_write",
        summary: "Create SJ issue: Add SnD",
        scopeKey: "tracker:SJ",
        details: {},
      },
      "https://jobs.tailnet-1a49.ts.net:8443",
    );
    expect(ping).toContain("Create SJ issue: Add SnD");
    expect(ping).toContain("https://jobs.tailnet-1a49.ts.net:8443/c/topic-abc");
  });
});

describe("PhotonBridge inbound routing and commands", () => {
  test("ignores unauthorized senders, outbound msgs, group chats, and cold-boot history", () =>
    withBridgeFixture(async ({ bridge, store }) => {
      const fake = createFakeSpace();

      const oldMsg = createFakeMessage({
        id: "old-1",
        senderId: "+12065550101",
        timestamp: new Date(Date.now() - 10 * 60 * 1000),
        content: { type: "text", text: "historical message from Hermes era" },
      });
      const oldMsg2 = createFakeMessage({
        id: "old-2",
        senderId: "+12065550101",
        timestamp: new Date(Date.now() - 8 * 60 * 1000),
        content: { type: "text", text: "/status" },
      });
      const oldMsg3 = createFakeMessage({
        id: "old-3",
        senderId: "+12065550101",
        timestamp: new Date(Date.now() - 5 * 60 * 1000),
        content: { type: "text", text: "another historical message" },
      });
      await bridge.handleInboundMessage(fake.space, oldMsg.msg);
      await bridge.handleInboundMessage(fake.space, oldMsg2.msg);
      await bridge.handleInboundMessage(fake.space, oldMsg3.msg);
      expect(fake.sent).toHaveLength(0);
      expect(store.photon.hasSeen("old-1")).toBe(true);
      expect(store.photon.hasSeen("old-2")).toBe(true);
      expect(store.photon.hasSeen("old-3")).toBe(true);

      // A fresh live message after cold-boot replay still executes normally.
      const liveCmd = createFakeMessage({
        id: "live-1",
        senderId: "+12065550101",
        timestamp: new Date(),
        content: { type: "text", text: "/status" },
      });
      await bridge.handleInboundMessage(fake.space, liveCmd.msg);
      expect(fake.sent).toHaveLength(1);
      fake.sent.length = 0;

      const stranger = createFakeMessage({
        id: "stranger-1",
        senderId: "+12065559999",
        content: { type: "text", text: "hello" },
      });
      await bridge.handleInboundMessage(fake.space, stranger.msg);
      expect(fake.sent).toHaveLength(0);

      const outbound = createFakeMessage({
        id: "out-1",
        senderId: "+12065550101",
        direction: "outbound",
        content: { type: "text", text: "my own echo" },
      });
      await bridge.handleInboundMessage(fake.space, outbound.msg);
      expect(fake.sent).toHaveLength(0);

      const groupSpace: PhotonReplySpace = { ...fake.space, type: "group" };
      const groupMsg = createFakeMessage({
        id: "grp-1",
        senderId: "+12065550101",
        content: { type: "text", text: "group ping" },
      });
      await bridge.handleInboundMessage(groupSpace, groupMsg.msg);
      expect(fake.sent).toHaveLength(0);
    }));

  test("handles slash commands and runs fixture turn with reaction, typing, and dedup", () =>
    withBridgeFixture(async ({ bridge, store }) => {
      const fake = createFakeSpace();

      const statusMsg = createFakeMessage({
        id: "cmd-status",
        senderId: "+12065550101",
        content: { type: "text", text: "/status" },
      });
      await bridge.handleInboundMessage(fake.space, statusMsg.msg);
      expect(fake.sent).toHaveLength(1);
      expect(statusMsg.getMeta().readCalled).toBe(true);

      // Duplicate message id is ignored
      await bridge.handleInboundMessage(fake.space, statusMsg.msg);
      expect(fake.sent).toHaveLength(1);

      // Create new topic with /new
      const newTopicMsg = createFakeMessage({
        id: "cmd-new",
        senderId: "+12065550101",
        content: { type: "text", text: "/new" },
      });
      await bridge.handleInboundMessage(fake.space, newTopicMsg.msg);
      expect(fake.sent).toHaveLength(2);
      const topicId = bridge.getStatus().activeSessionId;
      expect(topicId).not.toBe("home");

      // Send real turn with inbound text + attachment
      const turnMsg = createFakeMessage({
        id: "turn-1",
        senderId: "+12065550101",
        content: {
          type: "text",
          text: "Summarize my day",
        },
      });
      await bridge.handleInboundMessage(fake.space, turnMsg.msg);
      await vi.waitFor(
        () => {
          expect(turnMsg.getMeta().unsentReactions).toBe(1);
        },
        { timeout: 3000, interval: 10 },
      );

      expect(turnMsg.getMeta().reactions).toContain("👀");
      expect(fake.getTypingCounts().typingStarts).toBe(1);
      expect(fake.getTypingCounts().typingStops).toBe(1);
      expect(fake.sent.length).toBeGreaterThanOrEqual(3);
      expect(bridge.getAssignedPhone()).toBe("+12065550199");

      const state = await store.loadSessionState(topicId);
      expect(
        state.messages.some(
          (m) => m.role === "user" && m.source === "imessage",
        ),
      ).toBe(true);
      expect(state.messages.some((m) => m.role === "assistant")).toBe(true);

      // Switch back to /home
      const homeMsg = createFakeMessage({
        id: "cmd-home",
        senderId: "+12065550101",
        content: { type: "text", text: "/home" },
      });
      await bridge.handleInboundMessage(fake.space, homeMsg.msg);
      expect(bridge.getStatus().activeSessionId).toBe("home");
    }));
});

describe("runPhotonSessionTurn follow-up streams", () => {
  test("follows replacement stream when a Photon turn finishes with queued steers", () =>
    withBridgeFixture(async ({ store, runner }) => {
      const fake = createFakeSpace();
      const inbound = createFakeMessage({
        id: "turn-steer-1",
        senderId: "+12065550101",
        content: { type: "text", text: "Initial question" },
      });

      const appendAssistantMessage = async (
        messageId: string,
        streamId: string,
        parentMessageId: string,
        body: string,
      ) => {
        const now = new Date().toISOString();
        const seq = store.nextSeq("home");
        await store.appendEvent({
          seq,
          eventId: `evt-${messageId}`,
          sessionId: "home",
          streamId,
          timestamp: now,
          type: "message_created",
          message: {
            id: messageId,
            localKey: messageId,
            sessionId: "home",
            parentMessageId,
            role: "assistant",
            source: "web",
            status: "complete",
            createdAt: now,
            updatedAt: now,
            seq,
            parts: [
              {
                type: "text",
                partId: `txt-${messageId}`,
                text: body,
                state: "done",
              },
            ],
          },
        });
      };

      vi.spyOn(runner, "startAssistantTurn").mockImplementation(
        async ({ parentUserMessageId, modelId }) => {
          const stream1 = "run-initial";
          const msg1 = "msg-initial";
          await appendAssistantMessage(
            msg1,
            stream1,
            parentUserMessageId,
            "First turn answer",
          );
          await store.appendEvent({
            seq: store.nextSeq("home"),
            eventId: "evt-start-1",
            sessionId: "home",
            streamId: stream1,
            timestamp: new Date().toISOString(),
            type: "run_started",
            messageId: msg1,
            modelId,
          });

          queueMicrotask(() => {
            void (async () => {
              await store.appendEvent({
                seq: store.nextSeq("home"),
                eventId: "evt-done-1",
                sessionId: "home",
                streamId: stream1,
                timestamp: new Date().toISOString(),
                type: "run_completed",
                messageId: msg1,
                followUpPending: true,
              });

              const stream2 = "run-followup";
              const msg2 = "msg-followup";
              await appendAssistantMessage(
                msg2,
                stream2,
                msg1,
                "Follow-up steer answer",
              );
              await store.appendEvent({
                seq: store.nextSeq("home"),
                eventId: "evt-start-2",
                sessionId: "home",
                streamId: stream2,
                timestamp: new Date().toISOString(),
                type: "run_started",
                messageId: msg2,
                modelId,
              });
              await store.appendEvent({
                seq: store.nextSeq("home"),
                eventId: "evt-done-2",
                sessionId: "home",
                streamId: stream2,
                timestamp: new Date().toISOString(),
                type: "run_completed",
                messageId: msg2,
              });
            })();
          });

          return { streamId: stream1, messageId: msg1 };
        },
      );

      const errors: unknown[] = [];
      await runPhotonSessionTurn({
        space: fake.space,
        message: inbound.msg,
        sessionId: "home",
        promptText: "Initial question",
        attachments: [],
        irisPublicUrl: "https://jobs.tailnet-1a49.ts.net:8443",
        store,
        runner,
        onErrorLog: (err) => {
          errors.push(err);
        },
      });
      expect(errors).toHaveLength(0);

      const sentTexts = fake.sent.map((item) => JSON.stringify(item));
      expect(sentTexts.some((s) => s.includes("First turn answer"))).toBe(true);
      expect(sentTexts.some((s) => s.includes("Follow-up steer answer"))).toBe(
        true,
      );
      expect(fake.getTypingCounts().typingStops).toBe(1);
      expect(inbound.getMeta().unsentReactions).toBe(1);

      // Verify subscription was detached after follow-up completed.
      await store.appendEvent({
        seq: store.nextSeq("home"),
        eventId: "evt-after-finish",
        sessionId: "home",
        streamId: "run-followup",
        timestamp: new Date().toISOString(),
        type: "run_error",
        messageId: "msg-followup",
        errorText: "should not be delivered",
      });
      await Promise.resolve();
      expect(fake.sent).toHaveLength(2);
    }));
});
