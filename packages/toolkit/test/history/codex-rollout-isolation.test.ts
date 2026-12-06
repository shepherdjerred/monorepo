import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { HistoryIndex } from "#lib/history/index.ts";
import {
  defaultHistoryPaths,
  defaultHistoryRuntimePaths,
  type HistoryPaths,
} from "#lib/history/paths.ts";
import { createHistorySources } from "#lib/history/sources.ts";
import { createCodexRolloutSource } from "#lib/history/sources/codex-rollout.ts";
import { parseCodexRolloutUsage } from "#lib/history/sources/codex-usage.ts";
import { writeMirrorFixture } from "./history-fixtures/mirror.ts";

const tempRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempRoots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

function validRolloutJsonl(threadId: string, prompt: string): string {
  return [
    JSON.stringify({
      timestamp: "2026-11-02T10:00:00.000Z",
      type: "session_meta",
      payload: {
        id: threadId,
        cwd: "/Users/me/repo",
        git: { branch: "main" },
      },
    }),
    JSON.stringify({
      timestamp: "2026-11-02T10:00:01.000Z",
      type: "turn_context",
      payload: { model: "gpt-5.4" },
    }),
    JSON.stringify({
      timestamp: "2026-11-02T10:00:02.000Z",
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: prompt }],
      },
    }),
    JSON.stringify({
      timestamp: "2026-11-02T10:00:03.000Z",
      type: "response_item",
      payload: {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: "Done." }],
      },
    }),
  ].join("\n");
}

async function createRolloutDir(): Promise<{
  home: string;
  paths: HistoryPaths;
  dayDir: string;
}> {
  const home = await mkdtemp(path.join(os.tmpdir(), "codex-rollout-iso-"));
  tempRoots.push(home);
  const paths = defaultHistoryPaths(home);
  const dayDir = path.join(paths.codexSessionsDir, "2026", "11", "02");
  await mkdir(dayDir, { recursive: true });
  return { home, paths, dayDir };
}

describe("codex-rollout per-file corruption isolation", () => {
  test("skips a NUL-corrupted rollout file, indexes valid files, surfaces a diagnostic, and recovers when repaired", async () => {
    const { paths, dayDir } = await createRolloutDir();
    const goodOne = path.join(dayDir, "rollout-good-1.jsonl");
    const goodTwo = path.join(dayDir, "rollout-good-2.jsonl");
    const corrupt = path.join(dayDir, "rollout-corrupt.jsonl");
    await writeFile(goodOne, validRolloutJsonl("t-1", "First healthy session"));
    await writeFile(
      goodTwo,
      validRolloutJsonl("t-2", "Second healthy session"),
    );
    await writeFile(corrupt, "\u0000\u0000\u0000\u0000corrupt-ntfs-bytes\n");

    const source = createCodexRolloutSource();
    const first = await source.scan(paths);
    expect(first.available).toBe(true);
    expect(first.error).toBeNull();
    expect(first.documents).toHaveLength(2);
    expect(first.sourceIds).toEqual([
      "2026/11/02/rollout-good-1.jsonl",
      "2026/11/02/rollout-good-2.jsonl",
    ]);
    expect(first.warnings).toHaveLength(1);
    expect(first.warnings?.[0]).toContain("2026/11/02/rollout-corrupt.jsonl");
    source.commitScan?.();

    // Incremental re-scan does not crash, does not re-parse unchanged healthy files,
    // and keeps the corrupt file out of healthy signatures so it still warns.
    const second = await source.scan(paths);
    expect(second.available).toBe(true);
    expect(second.error).toBeNull();
    expect(second.complete).toBe(false);
    expect(second.documents).toEqual([]);
    expect(second.sourceIds).toEqual([
      "2026/11/02/rollout-good-1.jsonl",
      "2026/11/02/rollout-good-2.jsonl",
    ]);
    expect(second.warnings?.[0]).toContain("2026/11/02/rollout-corrupt.jsonl");
    source.commitScan?.();

    // Repairing the corrupt file allows it to be indexed cleanly on the next scan.
    await writeFile(corrupt, validRolloutJsonl("t-3", "Recovered session"));
    const third = await source.scan(paths);
    expect(third.available).toBe(true);
    expect(third.error).toBeNull();
    expect(third.warnings).toBeUndefined();
    expect(third.documents).toHaveLength(1);
    expect(third.documents[0]?.sourceId).toBe(
      "2026/11/02/rollout-corrupt.jsonl",
    );
    expect(third.sourceIds).toEqual([
      "2026/11/02/rollout-corrupt.jsonl",
      "2026/11/02/rollout-good-1.jsonl",
      "2026/11/02/rollout-good-2.jsonl",
    ]);
  });

  test("returns failedScanResult when every rollout file is corrupt", async () => {
    const { paths, dayDir } = await createRolloutDir();
    const corrupt = path.join(dayDir, "rollout-only-corrupt.jsonl");
    await writeFile(corrupt, "\u0000\u0000\u0000\n");

    const source = createCodexRolloutSource();
    const result = await source.scan(paths);
    expect(result.available).toBe(false);
    expect(result.error).toContain("Malformed Codex rollout line 1");
    expect(result.documents).toEqual([]);

    // Per-file parsers still throw strictly on corrupt files.
    await expect(parseCodexRolloutUsage(corrupt)).rejects.toThrow(
      /Malformed Codex rollout line 1/u,
    );
    const read = await source.read(paths, [
      {
        id: 1,
        source: "codex-mirror",
        sourceId: "2026/11/02/rollout-only-corrupt.jsonl",
        title: "Corrupt",
        path: corrupt,
        workspace: null,
        agent: "Codex",
        createdAt: "2026-11-02T10:00:00.000Z",
        updatedAt: "2026-11-02T10:00:00.000Z",
        excerpt: null,
      },
    ]);
    expect(read.error).toContain("Malformed Codex rollout line 1");
  });

  test("codex-mirror indexes healthy mirrored sessions alongside a NUL-corrupt file and ingests them", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "history-mirror-iso-"));
    tempRoots.push(home);
    const base = defaultHistoryPaths(home);
    const mirrorRoot = path.dirname(base.brimSyncMirrorIndex);
    const brimSyncMirrorIndex = await writeMirrorFixture(mirrorRoot);
    const paths = { ...base, brimSyncMirrorIndex };

    // Inject a NUL-corrupted rollout file into the mirrored Studio Codex sessions dir.
    const corruptPath = path.join(
      mirrorRoot,
      "studio",
      "codex",
      "sessions",
      "2026",
      "11",
      "02",
      "rollout-nul-corrupt.jsonl",
    );
    await writeFile(corruptPath, "\u0000\u0000\u0000\u0000");

    const codexMirror = createHistorySources().find(
      (entry) => entry.name === "codex-mirror",
    );
    if (codexMirror === undefined) {
      throw new Error("codex-mirror source missing");
    }

    const result = await codexMirror.scan(paths);
    expect(result.available).toBe(true);
    expect(result.error).toBeNull();
    expect(result.documents.length).toBeGreaterThan(0);
    expect(result.warnings?.[0]).toContain("rollout-nul-corrupt.jsonl");

    const index = await HistoryIndex.open(defaultHistoryRuntimePaths(home));
    try {
      await index.ingest([result]);
      const statuses = index.statuses(
        new Map([["codex-mirror", codexMirror.label]]),
      );
      const status = statuses.find((entry) => entry.source === "codex-mirror");
      expect(status?.available).toBe(true);
      expect(status?.error).toBeNull();
      expect(status?.indexedDocuments).toBe(result.sourceIds.length);
    } finally {
      index.close();
    }
  });
});
