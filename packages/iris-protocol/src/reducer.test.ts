import { describe, expect, it } from "vitest";
import { resolveActiveBranch, resolveMessageAncestry } from "#src/branch.ts";
import { StreamEventSchema } from "#src/events.ts";
import type { IrisMessage } from "#src/messages.ts";
import {
  applyStreamEvent,
  createInitialSessionStreamState,
  reconcileMessage,
} from "#src/reducer.ts";
import { UiNodeSchema } from "#src/ui-nodes.ts";

const NOW = "2026-12-26T18:00:00.000Z";

function makeMessage(
  overrides: Partial<IrisMessage> & { id: string },
): IrisMessage {
  return {
    localKey: overrides.localKey ?? overrides.id,
    sessionId: "topic-1",
    parentMessageId: null,
    role: "assistant",
    source: "web",
    status: "streaming",
    createdAt: NOW,
    updatedAt: NOW,
    seq: 1,
    parts: [],
    ...overrides,
  };
}

describe("reconcileMessage", () => {
  it("replaces optimistic clientTempId row while preserving localKey", () => {
    const optimistic = makeMessage({
      id: "temp-1",
      localKey: "temp-1",
      clientTempId: "temp-1",
      role: "user",
      status: "sending",
      seq: null,
    });
    const server = makeMessage({
      id: "msg-server-1",
      localKey: "msg-server-1",
      clientTempId: "temp-1",
      role: "user",
      status: "complete",
      seq: 5,
    });

    const afterPost = reconcileMessage([optimistic], server);
    expect(afterPost).toHaveLength(1);
    expect(afterPost[0]?.id).toBe("msg-server-1");
    expect(afterPost[0]?.localKey).toBe("temp-1");

    const afterDuplicateSse = reconcileMessage(afterPost, server);
    expect(afterDuplicateSse).toHaveLength(1);
    expect(afterDuplicateSse[0]?.localKey).toBe("temp-1");
  });
});

describe("applyStreamEvent", () => {
  it("streams text, resets a failed step cleanly, and preserves widget state patches", () => {
    const baseMsg = makeMessage({ id: "a1", seq: 1 });
    let state = createInitialSessionStreamState([baseMsg], 1);

    state = applyStreamEvent(
      state,
      StreamEventSchema.parse({
        seq: 2,
        eventId: "e2",
        sessionId: "topic-1",
        streamId: "run-1",
        timestamp: NOW,
        type: "run_started",
        messageId: "a1",
        modelId: "gpt-6.1-sol",
      }),
    );
    state = applyStreamEvent(
      state,
      StreamEventSchema.parse({
        seq: 3,
        eventId: "e3",
        sessionId: "topic-1",
        timestamp: NOW,
        type: "step_start",
        messageId: "a1",
        partId: "step-0",
        stepIndex: 0,
      }),
    );
    state = applyStreamEvent(
      state,
      StreamEventSchema.parse({
        seq: 4,
        eventId: "e4",
        sessionId: "topic-1",
        timestamp: NOW,
        type: "text_delta",
        messageId: "a1",
        partId: "txt-bad",
        delta: "partial garbage",
      }),
    );
    state = applyStreamEvent(
      state,
      StreamEventSchema.parse({
        seq: 5,
        eventId: "e5",
        sessionId: "topic-1",
        timestamp: NOW,
        type: "step_reset",
        messageId: "a1",
        stepIndex: 0,
      }),
    );
    expect(state.messages[0]?.parts).toHaveLength(1);

    state = applyStreamEvent(
      state,
      StreamEventSchema.parse({
        seq: 6,
        eventId: "e6",
        sessionId: "topic-1",
        timestamp: NOW,
        type: "ui_widget_patch",
        messageId: "a1",
        partId: "w-part-1",
        widgetId: "w1",
        revision: 1,
        status: "streaming",
        sourceCode: "<Card><Text>Hi</Text></Card>",
        fallbackMarkdown: "Hi",
      }),
    );
    state = applyStreamEvent(
      state,
      StreamEventSchema.parse({
        seq: 7,
        eventId: "e7",
        sessionId: "topic-1",
        timestamp: NOW,
        type: "ui_state_patch",
        messageId: "a1",
        widgetId: "w1",
        patch: { sliderValue: 42 },
      }),
    );
    state = applyStreamEvent(
      state,
      StreamEventSchema.parse({
        seq: 8,
        eventId: "e8",
        sessionId: "topic-1",
        timestamp: NOW,
        type: "ui_widget_patch",
        messageId: "a1",
        partId: "w-part-1",
        widgetId: "w1",
        revision: 2,
        status: "ready",
        sourceCode: "<Card><Text>Hi there</Text></Card>",
        compiledCode: "return h('Card', null, 'Hi there');",
        fallbackMarkdown: "Hi there",
      }),
    );

    const widgetPart = state.messages[0]?.parts[1];
    expect(widgetPart?.type).toBe("ui_widget");
    if (widgetPart?.type === "ui_widget") {
      expect(widgetPart.revision).toBe(2);
      expect(widgetPart.persistedState).toEqual({ sliderValue: 42 });
    }

    // Duplicate seq is ignored idempotently
    const deduped = applyStreamEvent(
      state,
      StreamEventSchema.parse({
        seq: 8,
        eventId: "e8-dup",
        sessionId: "topic-1",
        timestamp: NOW,
        type: "run_aborted",
        messageId: "a1",
      }),
    );
    expect(deduped.messages[0]?.status).toBe("streaming");
  });

  it("handles run_aborted preserving partial content and clearing active stream", () => {
    const baseMsg = makeMessage({ id: "a2", seq: 1 });
    let state = createInitialSessionStreamState([baseMsg], 1);
    state = applyStreamEvent(
      state,
      StreamEventSchema.parse({
        seq: 2,
        eventId: "e2",
        sessionId: "topic-1",
        streamId: "run-2",
        timestamp: NOW,
        type: "run_started",
        messageId: "a2",
        modelId: "claude-sonnet-5-6",
      }),
    );
    state = applyStreamEvent(
      state,
      StreamEventSchema.parse({
        seq: 3,
        eventId: "e3",
        sessionId: "topic-1",
        timestamp: NOW,
        type: "text_delta",
        messageId: "a2",
        partId: "t1",
        delta: "Halfway answer",
      }),
    );
    state = applyStreamEvent(
      state,
      StreamEventSchema.parse({
        seq: 4,
        eventId: "e4",
        sessionId: "topic-1",
        timestamp: NOW,
        type: "run_aborted",
        messageId: "a2",
        reason: "user_stop",
      }),
    );

    expect(state.activeStreamId).toBeNull();
    expect(state.messages[0]?.status).toBe("aborted");
    const part = state.messages[0]?.parts[0];
    expect(part?.type === "text" ? part.text : "").toBe("Halfway answer");
  });
});

describe("applyStreamEvent error persistence", () => {
  it("handles run_error persisting errorText onto the message", () => {
    const baseMsg = makeMessage({ id: "a3", seq: 1 });
    let state = createInitialSessionStreamState([baseMsg], 1);
    state = applyStreamEvent(
      state,
      StreamEventSchema.parse({
        seq: 2,
        eventId: "e2",
        sessionId: "topic-1",
        streamId: "run-3",
        timestamp: NOW,
        type: "run_started",
        messageId: "a3",
        modelId: "claude-sonnet-5-6",
      }),
    );
    state = applyStreamEvent(
      state,
      StreamEventSchema.parse({
        seq: 3,
        eventId: "e3",
        sessionId: "topic-1",
        timestamp: NOW,
        type: "run_error",
        messageId: "a3",
        errorText: "Upstream gateway returned HTTP 503",
      }),
    );

    expect(state.activeStreamId).toBeNull();
    expect(state.messages[0]?.status).toBe("error");
    expect(state.messages[0]?.errorText).toBe(
      "Upstream gateway returned HTTP 503",
    );
  });
});

describe("resolveActiveBranch & UiNodeSchema", () => {
  it("resolves non-destructive sibling edits and validates UiNode tree", () => {
    const u1 = makeMessage({
      id: "u1",
      role: "user",
      parentMessageId: null,
      seq: 1,
    });
    const a1 = makeMessage({
      id: "a1",
      role: "assistant",
      parentMessageId: "u1",
      seq: 2,
    });
    const a2 = makeMessage({
      id: "a2",
      role: "assistant",
      parentMessageId: "u1",
      seq: 3,
    });

    const latest = resolveActiveBranch([u1, a1, a2]);
    expect(latest.map((entry) => entry.message.id)).toEqual(["u1", "a2"]);
    expect(latest[1]?.siblingIndex).toBe(1);
    expect(latest[1]?.siblingCount).toBe(2);

    const first = resolveActiveBranch([u1, a1, a2], { u1: "a1" });
    expect(first.map((entry) => entry.message.id)).toEqual(["u1", "a1"]);
    expect(first[1]?.siblingIndex).toBe(0);

    const node = UiNodeSchema.parse({
      id: "root",
      type: "Card",
      props: { title: "Budget" },
      children: [
        { id: "m1", type: "Metric", props: { label: "Spend", value: "$120" } },
      ],
    });
    expect(node.type).toBe("Card");
  });

  it("resolves ancestry for an older sibling branch instead of newest fork", () => {
    const u1 = makeMessage({
      id: "u1",
      role: "user",
      parentMessageId: null,
      seq: 1,
    });
    const a1 = makeMessage({
      id: "a1",
      role: "assistant",
      parentMessageId: "u1",
      seq: 2,
    });
    const u1Edit = makeMessage({
      id: "u1-edit",
      role: "user",
      parentMessageId: null,
      seq: 3,
    });
    const a1Edit = makeMessage({
      id: "a1-edit",
      role: "assistant",
      parentMessageId: "u1-edit",
      seq: 4,
    });
    const u2OldBranch = makeMessage({
      id: "u2-old",
      role: "user",
      parentMessageId: "a1",
      seq: 5,
    });
    const a2Pending = makeMessage({
      id: "a2-pending",
      role: "assistant",
      parentMessageId: "u2-old",
      seq: 6,
    });
    const all = [u1, a1, u1Edit, a1Edit, u2OldBranch, a2Pending];

    // Default visible branch picks the edited root fork.
    expect(resolveActiveBranch(all).map((e) => e.message.id)).toEqual([
      "u1-edit",
      "a1-edit",
    ]);

    // Turn ancestry for a2Pending follows the older branch root -> u1 -> a1 -> u2-old.
    expect(
      resolveMessageAncestry(all, "a2-pending", { includeTarget: false }).map(
        (m) => m.id,
      ),
    ).toEqual(["u1", "a1", "u2-old"]);

    expect(resolveMessageAncestry(all, "a2-pending").map((m) => m.id)).toEqual([
      "u1",
      "a1",
      "u2-old",
      "a2-pending",
    ]);

    expect(resolveMessageAncestry(all, "missing")).toEqual([]);
  });
});
