import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { IrisMessage } from "@shepherdjerred/iris-protocol/messages";
import { describe, expect, it } from "vitest";
import {
  clearSessionContext,
  inspectSessionContext,
  removeSessionContextEntries,
} from "#src/brain/context-edit.ts";
import { prepareContextForTurn } from "#src/brain/context-manager.ts";
import { loadDaemonConfig } from "#src/config/paths.ts";

function makeMsg(
  id: string,
  role: "user" | "assistant" | "system",
  text: string,
  parentMessageId: string | null,
): IrisMessage {
  const now = "2026-12-27T12:00:00.000Z";
  return {
    id,
    localKey: id,
    sessionId: "home",
    parentMessageId,
    role,
    source: "web",
    status: "complete",
    createdAt: now,
    updatedAt: now,
    seq: 1,
    parts: [{ type: "text", partId: `p-${id}`, text, state: "done" }],
  };
}

describe("home selective context removal and clear", () => {
  it("selectively drops entries without resurrecting them on subsequent turns", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "iris-ctx-edit-"));
    try {
      const config = await loadDaemonConfig({
        irisHome: tmp,
        fixtureMode: true,
      });
      const msgs = [
        makeMsg("u1", "user", "Check Amazon order status", null),
        makeMsg(
          "a1",
          "assistant",
          "Your Amazon package arrives Tuesday.",
          "u1",
        ),
        makeMsg("u2", "user", "Remind me of my dentist time", "a1"),
        makeMsg("a2", "assistant", "Dentist is Thursday at 2pm.", "u2"),
      ];

      const before = await inspectSessionContext({
        sessionDir: tmp,
        branchMessages: msgs,
        modelId: "claude-sonnet-5-6",
      });
      expect(before.entries).toHaveLength(4);
      expect(before.activeMessageIds).toEqual(["u1", "a1", "u2", "a2"]);

      // Drop the Amazon exchange (u1, a1)
      const removed = await removeSessionContextEntries({
        sessionDir: tmp,
        branchMessages: msgs,
        messageIds: ["u1", "a1"],
      });
      expect(removed.removedCount).toBe(2);
      expect(removed.remainingCount).toBe(2);

      // Next turn arrives: u3 should append onto [u2, a2] without resurrecting u1/a1
      const nextMsgs = [
        ...msgs,
        makeMsg("u3", "user", "What else is on my calendar?", "a2"),
      ];
      const prepared = await prepareContextForTurn({
        config,
        sessionDir: tmp,
        branchMessages: nextMsgs,
        modelId: "claude-sonnet-5-6",
        llm: null,
      });
      expect(prepared.entries.map((e) => e.id)).toEqual(["u2", "a2", "u3"]);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it("clears all context and keeps subsequent turns clean across system divider", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "iris-ctx-clear-"));
    try {
      const config = await loadDaemonConfig({
        irisHome: tmp,
        fixtureMode: true,
      });
      const msgs = [
        makeMsg("u1", "user", "Old topic question", null),
        makeMsg("a1", "assistant", "Old topic answer", "u1"),
      ];

      const cleared = await clearSessionContext({
        sessionDir: tmp,
        branchMessages: msgs,
      });
      expect(cleared.removedCount).toBe(2);
      expect(cleared.remainingCount).toBe(0);

      const afterClear = [
        ...msgs,
        makeMsg("sys1", "system", "Context cleared", "a1"),
        makeMsg("u2", "user", "Brand new conversation", "sys1"),
      ];
      const prepared = await prepareContextForTurn({
        config,
        sessionDir: tmp,
        branchMessages: afterClear,
        modelId: "claude-sonnet-5-6",
        llm: null,
      });
      expect(prepared.entries.map((e) => e.id)).toEqual(["u2"]);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});
