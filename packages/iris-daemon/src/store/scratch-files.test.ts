import {
  mkdir,
  mkdtemp,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { TRPCError } from "@trpc/server";
import { afterEach, describe, expect, it } from "vitest";
import { FreeHandGatewayRunner } from "#src/brain/agent-runner.ts";
import { executeAttachFile } from "#src/brain/attach-tool.ts";
import { ensureIrisDirectories, loadDaemonConfig } from "#src/config/paths.ts";
import { ApprovalBroker } from "#src/node/approval-broker.ts";
import type { ExecutionTarget } from "#src/node/seatbelt-target.ts";
import { irisTrpc } from "#src/server/router-helpers.ts";
import { createIrisRouter } from "#src/server/router.ts";
import {
  ScratchNotFoundError,
  listScratchFiles,
  readScratchFile,
} from "#src/store/scratch-files.ts";
import { FileSqliteSessionStore } from "#src/store/session-store.ts";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "iris-scratch-test-"));
  tempDirs.push(dir);
  return dir;
}

async function putFile(
  filePath: string,
  content: string | Uint8Array,
): Promise<string> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, content);
  return filePath;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

const NOOP_EXEC = {
  stdout: "",
  stderr: "",
  exitCode: 0,
  durationMs: 0,
  timedOut: false,
} as const;
const NOOP_TARGET: ExecutionTarget = {
  id: "scratch-test-noop",
  exec: () => Promise.resolve(NOOP_EXEC),
  execArgv: () => Promise.resolve(NOOP_EXEC),
};

describe("scratch-files listing & reading", () => {
  it("returns empty array when scratch directory does not exist", async () => {
    const missing = path.join(await makeTempDir(), "missing");
    expect(await listScratchFiles(missing)).toEqual([]);
  });

  it("lists nested files up to depth 5, skips ignored dirs & escaping symlinks, detects binaries, and sorts", async () => {
    const base = await makeTempDir();
    const scratch = path.join(base, "scratch");
    const outsideFile = await putFile(path.join(base, "outside.txt"), "secret");
    const outsideDir = path.join(base, "outside-dir");
    await putFile(path.join(outsideDir, "leaked.txt"), "secret");

    const fileA = await putFile(path.join(scratch, "a-tie.md"), "alpha");
    const fileB = await putFile(path.join(scratch, "b-tie.md"), "beta");
    const newest = await putFile(
      path.join(scratch, "notes", "plan.md"),
      "# Plan\n",
    );
    const imgFile = await putFile(
      path.join(scratch, "assets", "chart.png"),
      Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    );
    const nulFile = await putFile(
      path.join(scratch, "raw.dat"),
      Buffer.from([0x41, 0x00, 0x42]),
    );
    const depth5 = await putFile(
      path.join(scratch, "d1/d2/d3/d4/d5/ok.txt"),
      "d5",
    );
    await putFile(path.join(scratch, "d1/d2/d3/d4/d5/d6/too-deep.txt"), "d6");

    const ignoredDirs = [".git", "node_modules", "__pycache__", ".venv"];
    for (const ignored of ignoredDirs) {
      await putFile(path.join(scratch, ignored, "skip.txt"), "ignored");
    }

    await Promise.all([
      symlink(outsideFile, path.join(scratch, "escape-file.txt")),
      symlink(outsideDir, path.join(scratch, "escape-dir")),
      symlink(scratch, path.join(scratch, "self-loop")),
      symlink(newest, path.join(scratch, "latest-plan.md")),
    ]);

    const [tOld, tTie, tNew] = [
      new Date("2026-01-01T00:00:00.000Z"),
      new Date("2026-01-02T00:00:00.000Z"),
      new Date("2026-01-03T00:00:00.000Z"),
    ] as const;
    await Promise.all([
      utimes(imgFile, tOld, tOld),
      utimes(nulFile, tOld, tOld),
      utimes(depth5, tOld, tOld),
      utimes(fileA, tTie, tTie),
      utimes(fileB, tTie, tTie),
      utimes(newest, tNew, tNew),
    ]);

    const listed = await listScratchFiles(scratch);
    const relPaths = listed.map((f) => f.relativePath);
    expect(relPaths).toContain("d1/d2/d3/d4/d5/ok.txt");
    expect(relPaths).not.toContain("d1/d2/d3/d4/d5/d6/too-deep.txt");
    expect(relPaths).not.toContain("escape-file.txt");
    expect(relPaths).not.toContain("escape-dir/leaked.txt");
    for (const ignored of ignoredDirs) {
      expect(relPaths.some((p) => p.includes(ignored))).toBe(false);
    }

    expect(relPaths.slice(0, 4)).toEqual([
      "latest-plan.md",
      "notes/plan.md",
      "a-tie.md",
      "b-tie.md",
    ]);
    expect(
      listed.find((f) => f.relativePath === "assets/chart.png")?.isBinary,
    ).toBe(true);
    expect(listed.find((f) => f.relativePath === "raw.dat")?.isBinary).toBe(
      true,
    );
    expect(
      listed.find((f) => f.relativePath === "notes/plan.md"),
    ).toMatchObject({ name: "plan.md", sizeBytes: 7, isBinary: false });
  });

  it("enforces the 200-file listing cap", async () => {
    const scratch = path.join(await makeTempDir(), "scratch");
    await mkdir(scratch, { recursive: true });
    await Promise.all(
      Array.from({ length: 215 }, (_, idx) =>
        writeFile(
          path.join(scratch, `f-${String(idx).padStart(3, "0")}.txt`),
          "x",
        ),
      ),
    );
    expect(await listScratchFiles(scratch)).toHaveLength(200);
  });

  it("reads text, truncates above 128 KiB, and marks binary files", async () => {
    const scratch = path.join(await makeTempDir(), "scratch");
    const cap = 128 * 1024;
    await Promise.all([
      putFile(path.join(scratch, "exact.txt"), "a".repeat(cap)),
      putFile(path.join(scratch, "big.txt"), "b".repeat(cap + 500)),
      putFile(
        path.join(scratch, "photo.png"),
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]),
      ),
      putFile(
        path.join(scratch, "opaque.custom"),
        Buffer.from([0x48, 0x69, 0x00, 0x21]),
      ),
    ]);

    const exact = await readScratchFile(scratch, "exact.txt");
    expect(exact).toMatchObject({
      truncated: false,
      isBinary: false,
      sizeBytes: cap,
    });
    expect(exact.content.length).toBe(cap);

    const big = await readScratchFile(scratch, "big.txt");
    expect(big).toMatchObject({
      truncated: true,
      isBinary: false,
      sizeBytes: cap + 500,
    });
    expect(big.content.length).toBe(cap);

    expect(await readScratchFile(scratch, "photo.png")).toMatchObject({
      isBinary: true,
      truncated: false,
      content: "",
      sizeBytes: 6,
    });
    expect(await readScratchFile(scratch, "opaque.custom")).toMatchObject({
      isBinary: true,
      truncated: false,
      content: "",
    });
  });

  it("rejects traversal, absolute, NUL, and escaping symlink paths", async () => {
    const base = await makeTempDir();
    const scratch = path.join(base, "scratch");
    const outsideFile = await putFile(
      path.join(base, "secret.txt"),
      "top-secret",
    );
    const outsideDir = path.join(base, "outside");
    await Promise.all([
      putFile(path.join(outsideDir, "item.txt"), "top-secret"),
      putFile(path.join(scratch, "sub", "ok.txt"), "ok"),
      putFile(path.join(scratch, "ok.txt"), "ok"),
    ]);
    await Promise.all([
      symlink(outsideFile, path.join(scratch, "escape-link.txt")),
      symlink(outsideDir, path.join(scratch, "escape-dir")),
      symlink(
        path.join(base, "nonexistent-outside.txt"),
        path.join(scratch, "dangling-escape.txt"),
      ),
    ]);

    const badPaths = [
      "",
      ".",
      "..",
      "../secret.txt",
      "sub/../../secret.txt",
      "sub/../ok.txt",
      "/etc/passwd",
      outsideFile,
      "ok\0.txt",
      String.raw`..\secret.txt`,
      "escape-link.txt",
      "escape-dir/item.txt",
      "escape-dir/missing.txt",
      "dangling-escape.txt",
    ];
    for (const badPath of badPaths) {
      await expect(readScratchFile(scratch, badPath)).rejects.toThrow(
        "Path outside scratch directory",
      );
    }
    await expect(
      readScratchFile(scratch, "does-not-exist.md"),
    ).rejects.toBeInstanceOf(ScratchNotFoundError);
  });
});

describe("session scratch dir, attach_file resolution, and tRPC endpoints", () => {
  it("creates scratch dir on topic creation, resolves attach_file in scratch first, and serves tRPC queries", async () => {
    const irisHome = await makeTempDir();
    const config = await loadDaemonConfig({ irisHome, fixtureMode: true });
    await ensureIrisDirectories(config);
    const store = new FileSqliteSessionStore(config);
    await store.initialize();

    try {
      const topic = await store.createTopic({
        title: "Scratchpad Topic",
        modelId: config.defaultDeepModel,
        modelTier: "deep",
        ephemeral: false,
      });
      const scratchDir = store.getSessionScratchDir(topic.id);
      expect(scratchDir).toBe(
        path.join(store.getSessionDir(topic.id), "scratch"),
      );
      const scratchStat = await stat(scratchDir);
      expect(scratchStat.isDirectory()).toBe(true);

      await Promise.all([
        putFile(path.join(scratchDir, "TODO.md"), "- [x] Phase 1\n"),
        putFile(path.join(scratchDir, "chart.txt"), "from-scratch"),
        putFile(path.join(config.workspaceDir, "chart.txt"), "from-workspace"),
        putFile(
          path.join(config.workspaceDir, "workspace-only.txt"),
          "fallback-ok",
        ),
      ]);

      const broker = new ApprovalBroker({ config, store });
      const runner = new FreeHandGatewayRunner({
        config,
        store,
        target: NOOP_TARGET,
      });
      const caller = irisTrpc.createCallerFactory(createIrisRouter())({
        config,
        store,
        runner,
        broker,
      });

      const listed = await caller.sessions.listScratchFiles({
        sessionId: topic.id,
      });
      expect(listed.files.map((f) => f.relativePath).sort()).toEqual([
        "TODO.md",
        "chart.txt",
      ]);

      const readRes = await caller.sessions.readScratchFile({
        sessionId: topic.id,
        relativePath: "TODO.md",
      });
      expect(readRes).toMatchObject({
        content: "- [x] Phase 1\n",
        isBinary: false,
        truncated: false,
      });

      const badReq = { code: "BAD_REQUEST" } satisfies Partial<TRPCError>;
      const notFound = { code: "NOT_FOUND" } satisfies Partial<TRPCError>;
      await expect(
        caller.sessions.readScratchFile({
          sessionId: topic.id,
          relativePath: "../meta.json",
        }),
      ).rejects.toMatchObject(badReq);
      await expect(
        caller.sessions.readScratchFile({
          sessionId: topic.id,
          relativePath: "missing.md",
        }),
      ).rejects.toMatchObject(notFound);
      await expect(
        caller.sessions.listScratchFiles({ sessionId: "topic-unknown" }),
      ).rejects.toMatchObject(notFound);

      const now = new Date().toISOString();
      await store.appendEvent({
        seq: store.nextSeq(topic.id),
        eventId: "evt-asst-1",
        sessionId: topic.id,
        timestamp: now,
        type: "message_created",
        message: {
          id: "msg-asst-1",
          localKey: "msg-asst-1",
          sessionId: topic.id,
          parentMessageId: null,
          role: "assistant",
          source: "web",
          status: "streaming",
          createdAt: now,
          updatedAt: now,
          seq: 1,
          parts: [],
        },
      });
      const ctx = {
        config,
        session: topic,
        streamId: "run-1",
        getMessageId: () => "msg-asst-1",
        signal: new AbortController().signal,
        store,
        target: NOOP_TARGET,
      };

      const fromScratch = await executeAttachFile(
        ctx,
        { path: "chart.txt" },
        "call-att-scratch",
      );
      expect(fromScratch.ok).toBe(true);
      if (fromScratch.blobRef !== undefined) {
        const stored = await Bun.file(
          store.resolveAttachmentPath(topic.id, fromScratch.blobRef),
        ).text();
        expect(stored).toBe("from-scratch");
      }

      const fromWorkspace = await executeAttachFile(
        ctx,
        { path: "workspace-only.txt" },
        "call-att-workspace",
      );
      expect(fromWorkspace.ok).toBe(true);
      if (fromWorkspace.blobRef !== undefined) {
        const stored = await Bun.file(
          store.resolveAttachmentPath(topic.id, fromWorkspace.blobRef),
        ).text();
        expect(stored).toBe("fallback-ok");
      }
    } finally {
      store.close();
    }
  });
});
