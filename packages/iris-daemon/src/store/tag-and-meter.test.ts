import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { IrisMessage } from "@shepherdjerred/iris-protocol/messages";
import { describe, expect, test } from "vitest";
import {
  checkMidTurnContextEdit,
  prepareContextForTurn,
  recordTurnMeterAndContext,
} from "#src/brain/context-manager.ts";
import { modelMessagesToContextEntries } from "#src/brain/context-format.ts";
import { loadDaemonConfig } from "#src/config/paths.ts";
import { FileTagStore } from "#src/store/tag-store.ts";

function makeMsg(
  id: string,
  role: "user" | "assistant",
  text: string,
  parentMessageId: string | null,
): IrisMessage {
  const now = "2026-12-31T12:00:00.000Z";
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

describe("FreeHand harness-meter injection and validation", () => {
  test("embeds <harness-meter> into the newest user message instead of a trailing standalone user turn", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "iris-meter-"));
    try {
      const config = await loadDaemonConfig({
        irisHome: tmp,
        fixtureMode: true,
      });
      const u1 = makeMsg("u1", "user", "Hello", null);
      const a1 = makeMsg("a1", "assistant", "Hi there!", "u1");
      await prepareContextForTurn({
        config,
        sessionDir: tmp,
        branchMessages: [u1],
        modelId: "claude-sonnet-5-6",
        llm: null,
      });
      await recordTurnMeterAndContext({
        sessionDir: tmp,
        assistantMessage: a1,
        modelId: "claude-sonnet-5-6",
        inputTokens: 1200,
        cachedInputTokens: 0,
        outputTokens: 100,
        durationMs: 900,
      });

      const u2 = makeMsg("u2", "user", "What is 2+2?", "a1");
      const prepared = await prepareContextForTurn({
        config,
        sessionDir: tmp,
        branchMessages: [u1, a1, u2],
        modelId: "claude-sonnet-5-6",
        llm: null,
      });

      expect(prepared.modelMessages).toHaveLength(3);
      const last = prepared.modelMessages.at(-1);
      expect(last?.role).toBe("user");
      expect(typeof last?.content).toBe("string");
      if (typeof last?.content === "string") {
        expect(last.content).toContain("<harness-meter>");
        expect(last.content.endsWith("What is 2+2?")).toBe(true);
      }

      const synced = modelMessagesToContextEntries(prepared.modelMessages, {
        existingEntries: prepared.entries,
      });
      expect(synced.at(-1)?.text).toBe("What is 2+2?");
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  test("returns validation feedback when context.json is edited with invalid schema", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "iris-ctx-invalid-"));
    try {
      const config = await loadDaemonConfig({
        irisHome: tmp,
        fixtureMode: true,
      });
      const prepared = await prepareContextForTurn({
        config,
        sessionDir: tmp,
        branchMessages: [makeMsg("u1", "user", "Test", null)],
        modelId: "claude-sonnet-5-6",
        llm: null,
      });
      await writeFile(
        path.join(tmp, "context.json"),
        JSON.stringify({ wrong: true }),
        "utf8",
      );
      const check = await checkMidTurnContextEdit({
        config,
        sessionDir: tmp,
        lastWrittenHash: prepared.writtenHash,
      });
      expect(check.edited).toBe(false);
      expect(check.validationError).toContain(
        "Ignored invalid context.json edit",
      );
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});

describe("FileTagStore", () => {
  test("creates, lists, updates, rejects duplicates, and deletes tags", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "iris-tags-"));
    try {
      const store = new FileTagStore(tmp);
      await store.initialize();
      const work = await store.create({ name: "Work", color: "#3B6FD8" });
      expect(work.color).toBe("#3b6fd8");
      await expect(
        store.create({ name: "work", color: "#c2593a" }),
      ).rejects.toThrow(/already exists/u);

      const updated = await store.update({
        id: work.id,
        name: "Deep Work",
        color: "#4b8a64",
      });
      expect(updated.name).toBe("Deep Work");
      expect(updated.color).toBe("#4b8a64");

      const reloaded = new FileTagStore(tmp);
      await reloaded.initialize();
      expect(reloaded.list().map((t) => t.name)).toEqual(["Deep Work"]);

      expect(await reloaded.delete(work.id)).toBe(true);
      expect(reloaded.list()).toHaveLength(0);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});
