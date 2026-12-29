import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { resolveActiveBranch } from "@shepherdjerred/iris-protocol/branch";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { FreeHandGatewayRunner } from "#src/brain/agent-runner.ts";
import { parseImportArgs } from "#src/cli/iris-import.ts";
import { ensureIrisDirectories, loadDaemonConfig } from "#src/config/paths.ts";
import {
  buildStoreZip,
  CHATGPT_PARENT_ONLY_FIXTURE,
  CHATGPT_SHARD_0,
  CHATGPT_SHARD_1,
  CLAUDE_FIXTURE,
  GEMINI_HTML_FIXTURE,
  GEMINI_JSON_FIXTURE,
} from "#src/import/import-fixtures.test-support.ts";
import { importChatArchiveFile } from "#src/import/import-runner.ts";
import { ApprovalBroker } from "#src/node/approval-broker.ts";
import { LocalJobsSeatbeltTarget } from "#src/node/seatbelt-target.ts";
import { spawnAndCapture } from "#src/node/spawn-capture.ts";
import { createIrisApp } from "#src/server/app.ts";
import { FileSqliteSessionStore } from "#src/store/session-store.ts";

const tempDirs: string[] = [];

const TrpcSessionGetSchema = z.object({
  result: z.object({
    data: z.object({
      messages: z.array(z.unknown()),
    }),
  }),
});

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempDir(prefix = "iris-import-test-"): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function setupTestStore() {
  const irisHome = await makeTempDir("iris-home-");
  const config = await loadDaemonConfig({ irisHome, fixtureMode: true });
  await ensureIrisDirectories(config);
  const store = new FileSqliteSessionStore(config);
  await store.initialize();
  return { config, store };
}

describe("ChatGPT importer", () => {
  it("imports sharded ZIP with DAG branches, thoughts, multimodal_text, dry-run, FTS5 & dedup", async () => {
    const { config, store } = await setupTestStore();
    const workDir = await makeTempDir("cgpt-zip-");
    const zipPath = path.join(workDir, "chatgpt-export.zip");
    const zipBytes = buildStoreZip([
      { name: "images/photo.png", content: "not-json-binary" },
      {
        name: "conversations-001.json",
        content: JSON.stringify(CHATGPT_SHARD_1),
      },
      {
        name: "conversations-000.json",
        content: JSON.stringify(CHATGPT_SHARD_0),
      },
    ]);
    await writeFile(zipPath, zipBytes);

    const dry = await importChatArchiveFile({
      store,
      config,
      filePath: zipPath,
      dryRun: true,
    });
    expect(dry).toMatchObject({
      format: "chatgpt",
      totalParsed: 3,
      importedCount: 2,
      skippedDuplicates: 0,
      emptySkipped: 1,
      totalMessages: 5,
      dryRun: true,
      errors: [],
    });
    expect(store.listSessions()).toHaveLength(1);

    const live = await importChatArchiveFile({
      store,
      config,
      filePath: zipPath,
    });
    expect(live).toMatchObject({
      format: "chatgpt",
      importedCount: 2,
      skippedDuplicates: 0,
      emptySkipped: 1,
      totalMessages: 5,
      dryRun: false,
    });

    const sessions = store.listSessions();
    const dagMeta = sessions.find((s) => s.externalId === "cgpt-dag-1");
    expect(dagMeta).toBeDefined();
    expect(dagMeta?.externalSource).toBe("chatgpt");
    expect(dagMeta?.archivedAt).not.toBeNull();
    expect(dagMeta?.importedAt).toBeDefined();
    if (dagMeta === undefined) return;

    const loaded = await store.loadSessionState(dagMeta.id);
    expect(loaded.messages).toHaveLength(3);
    expect(loaded.messages[0]?.source).toBe("import");
    expect(loaded.messages[0]?.parts[0]).toMatchObject({
      type: "text",
      text: "[Image attachment]\nInspect this architecture diagram for quantum-lattice-42",
    });

    const branchA = loaded.messages.find((m) =>
      m.parts.some((p) => p.type === "text" && p.text.includes("Branch A")),
    );
    expect(branchA?.parts[0]).toMatchObject({
      type: "reasoning",
      text: "**Analyze diagram**\nChecking queue topology",
    });

    const activeBranch = resolveActiveBranch(loaded.messages);
    expect(activeBranch).toHaveLength(2);
    expect(activeBranch[1]?.siblingCount).toBe(2);

    const sessionsById = new Map(sessions.map((s) => [s.id, s]));
    const hits = store.search.search({
      query: "quantum-lattice-42",
      includeArchived: true,
      limit: 10,
      sessionsById,
    });
    expect(hits).toHaveLength(1);
    expect(hits[0]?.sessionId).toBe(dagMeta.id);

    const second = await importChatArchiveFile({
      store,
      config,
      filePath: zipPath,
    });
    expect(second).toMatchObject({
      importedCount: 0,
      skippedDuplicates: 2,
      emptySkipped: 1,
    });
    store.close();
  });
});

describe("Claude & Gemini importers", () => {
  it("imports Claude Web exports with thinking blocks, legacy text, and attachments", async () => {
    const { config, store } = await setupTestStore();
    const dir = await makeTempDir("claude-");
    const filePath = path.join(dir, "conversations.json");
    await writeFile(filePath, JSON.stringify(CLAUDE_FIXTURE), "utf8");

    const summary = await importChatArchiveFile({
      store,
      config,
      filePath,
      archived: false,
    });
    expect(summary).toMatchObject({
      format: "claude",
      importedCount: 1,
      totalMessages: 2,
    });
    const meta = store
      .listSessions()
      .find((s) => s.externalId === "claude-uuid-1");
    expect(meta?.externalSource).toBe("claude");
    expect(meta?.archivedAt).toBeNull();
    if (meta === undefined) return;

    const state = await store.loadSessionState(meta.id);
    expect(state.messages).toHaveLength(2);
    expect(state.messages[1]?.parentMessageId).toBe(state.messages[0]?.id);
    expect(state.messages[0]?.parts[0]).toMatchObject({
      type: "text",
      text: "Review this cache plan\n\n[Attachments: cache-spec.md]",
    });
    expect(state.messages[1]?.parts[0]).toMatchObject({
      type: "reasoning",
      text: "Evaluating LRU eviction.",
    });
    store.close();
  });

  it("clusters Gemini Takeout JSON (30-min window, HTML strip) and parses MyActivity.html", async () => {
    const { config, store } = await setupTestStore();
    const dir = await makeTempDir("gemini-");
    const jsonPath = path.join(dir, "MyActivity.json");
    await writeFile(jsonPath, JSON.stringify(GEMINI_JSON_FIXTURE), "utf8");

    const first = await importChatArchiveFile({
      store,
      config,
      filePath: jsonPath,
    });
    expect(first).toMatchObject({
      format: "gemini",
      totalParsed: 2,
      importedCount: 2,
      totalMessages: 6,
    });
    const raftMeta = store
      .listSessions()
      .find((s) => s.title === "Explain Raft");
    expect(raftMeta?.externalSource).toBe("gemini");
    if (raftMeta !== undefined) {
      const state = await store.loadSessionState(raftMeta.id);
      expect(state.messages).toHaveLength(4);
      expect(state.messages[1]?.parts[0]).toMatchObject({
        type: "text",
        text: "Line one\nLine two",
      });
      expect(state.messages[3]?.parts[0]).toMatchObject({
        type: "text",
        text: `It uses "terms" & 'votes'.`,
      });
    }
    const dedup = await importChatArchiveFile({
      store,
      config,
      filePath: jsonPath,
    });
    expect(dedup).toMatchObject({ importedCount: 0, skippedDuplicates: 2 });

    const htmlPath = path.join(dir, "MyActivity.html");
    await writeFile(htmlPath, GEMINI_HTML_FIXTURE, "utf8");
    const htmlRes = await importChatArchiveFile({
      store,
      config,
      filePath: htmlPath,
    });
    expect(htmlRes).toMatchObject({
      format: "gemini",
      importedCount: 1,
      totalMessages: 2,
    });
    store.close();
  });
});

describe("HTTP /api/import & iris-import CLI", () => {
  it("handles multipart uploads, tRPC sessions.get, validation errors, and CLI --help", async () => {
    const { config, store } = await setupTestStore();
    const target = new LocalJobsSeatbeltTarget(config);
    const runner = new FreeHandGatewayRunner({ config, store, target });
    const broker = new ApprovalBroker({ config, store });
    const app = createIrisApp({ config, store, runner, broker });

    const form = new FormData();
    form.append(
      "file",
      new File([JSON.stringify(CHATGPT_SHARD_1)], "conversations.json", {
        type: "application/json",
      }),
    );
    form.append("format", "auto");
    form.append("archived", "true");

    const res = await app.request("/api/import", {
      method: "POST",
      body: form,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      format: "chatgpt",
      importedCount: 1,
      emptySkipped: 1,
      skippedDuplicates: 0,
    });

    const imported = store
      .listSessions()
      .find((s) => s.externalId === "cgpt-shard-2");
    expect(imported).toBeDefined();
    if (imported !== undefined) {
      const trpcRes = await app.request(
        `/trpc/sessions.get?input=${encodeURIComponent(JSON.stringify({ sessionId: imported.id }))}`,
      );
      expect(trpcRes.status).toBe(200);
      const trpcBody = TrpcSessionGetSchema.parse(await trpcRes.json());
      expect(trpcBody.result.data.messages).toHaveLength(2);
    }

    const badForm = new FormData();
    badForm.append("file", new File(["[]"], "empty.json"));
    badForm.append("format", "invalid");
    const badRes = await app.request("/api/import", {
      method: "POST",
      body: badForm,
    });
    expect(badRes.status).toBe(400);

    expect(
      parseImportArgs([
        "--format=claude",
        "--dry-run",
        "--unarchived",
        "--offline",
        "--json",
        "a.json",
      ]),
    ).toEqual({
      help: false,
      inputPath: "a.json",
      format: "claude",
      dryRun: true,
      archived: false,
      offline: true,
      json: true,
    });

    const helpRes = await spawnAndCapture([
      "bun",
      "run",
      path.resolve(import.meta.dirname, "../cli/iris-import.ts"),
      "--help",
    ]);
    expect(helpRes.exitCode).toBe(0);
    expect(helpRes.stdout).toContain("Usage: iris-import");
    store.close();
  });

  it("parses 2026 ChatGPT parent-only mapping DAG where children arrays are empty", async () => {
    const dir = await makeTempDir("iris-import-parent-only-");
    const jsonPath = path.join(dir, "conversations-000.json");
    await writeFile(
      jsonPath,
      JSON.stringify(CHATGPT_PARENT_ONLY_FIXTURE),
      "utf8",
    );
    const { config, store } = await setupTestStore();
    const summary = await importChatArchiveFile({
      store,
      config,
      filePath: jsonPath,
      format: "auto",
      dryRun: false,
      archived: true,
    });
    expect(summary).toMatchObject({
      format: "chatgpt",
      totalParsed: 1,
      importedCount: 1,
      totalMessages: 3,
      emptySkipped: 0,
    });
    const imported = store
      .listSessions()
      .find((s) => s.externalId === "cgpt-2026-parent-only");
    const state = await store.loadSessionState(imported?.id ?? "");
    const replies = state.messages.filter((m) => m.role === "assistant");
    expect(replies).toHaveLength(2);
    expect(replies[0]?.parentMessageId).toBe(replies[1]?.parentMessageId);
    expect(replies[1]?.parts[0]).toMatchObject({
      type: "text",
      text: "Regenerated reply",
    });
    store.close();
  });
});
