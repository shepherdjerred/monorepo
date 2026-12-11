import { Database } from "bun:sqlite";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveTakeoverSession } from "#lib/brim/takeover/resolve.ts";
import {
  extractCodexResumeSessionId,
  parseHcTerminalJson,
} from "#lib/brim/takeover/terminal.ts";
import {
  defaultHistoryPaths,
  defaultHistoryRuntimePaths,
  type HistoryPaths,
} from "#lib/history/paths.ts";
import { createCodexSource } from "#lib/history/sources/codex-scan.ts";
import type { HistorySource } from "#lib/history/types.ts";

const RESUMED = "01a2233e-26b9-7b93-b3ed-67c2e7230464";
const NEWER = "019b0000-0000-7000-8000-000000000001";
const CODEX_BIN = "/Users/test/.local/state/codex-cask/0.173.0/bin/codex";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

type Fixture = {
  readonly historyPaths: HistoryPaths;
  readonly runtimePaths: ReturnType<typeof defaultHistoryRuntimePaths>;
  readonly workspace: string;
};

function writeDatabase(
  filePath: string,
  schema: string,
  seed: (database: Database) => void,
): void {
  const database = new Database(filePath);
  database.run(schema);
  seed(database);
  database.close();
}

function threadItem(item: {
  readonly threadId: string;
  readonly ordinal: number;
  readonly createdAt: string;
  readonly itemType: "userMessage" | "agentMessage";
  readonly text: string;
}): readonly (string | number)[] {
  return [
    item.threadId,
    "turn",
    `item-${String(item.ordinal)}`,
    item.ordinal,
    Date.parse(item.createdAt),
    JSON.stringify({ type: item.itemType, text: item.text }),
    item.itemType,
    0,
  ];
}

/**
 * A resumed, long-lived Codex thread plus a newer thread in the same
 * workspace. Thread history carries no cwd and the legacy catalog does not
 * know either thread: only `state_5.sqlite` ties them to the workspace.
 */
async function writeCodexFixture(): Promise<Fixture> {
  const root = await mkdtemp(path.join(os.tmpdir(), "brim-takeover-codex-"));
  tempDirs.push(root);
  const historyPaths = defaultHistoryPaths(root);
  const workspace = path.join(root, "worktrees", "storm-promotion-review");
  await mkdir(workspace, { recursive: true });
  await mkdir(historyPaths.codexDir, { recursive: true });

  writeDatabase(
    path.join(historyPaths.codexDir, "thread_history_1.sqlite"),
    "CREATE TABLE thread_items (thread_id TEXT, turn_id TEXT, item_id TEXT, rollout_ordinal INTEGER, created_at_ms INTEGER, item_json TEXT, item_type TEXT, updated_at_ordinal INTEGER, PRIMARY KEY (thread_id, turn_id, item_id));",
    (database) => {
      const insert = database.prepare(
        "INSERT INTO thread_items VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      );
      for (const row of [
        threadItem({
          threadId: RESUMED,
          ordinal: 1,
          createdAt: "2026-11-28T17:40:07.498Z",
          itemType: "userMessage",
          text: "Let's take a look at The Storm promotion",
        }),
        threadItem({
          threadId: RESUMED,
          ordinal: 2,
          createdAt: "2026-12-05T07:26:33.858Z",
          itemType: "agentMessage",
          text: "Promotion review notes are ready.",
        }),
        threadItem({
          threadId: NEWER,
          ordinal: 1,
          createdAt: "2026-12-09T10:00:00.000Z",
          itemType: "userMessage",
          text: "Unrelated newer task in the same worktree",
        }),
      ]) {
        insert.run(...row);
      }
    },
  );
  writeDatabase(
    path.join(historyPaths.codexDir, "state_5.sqlite"),
    "CREATE TABLE threads (id TEXT PRIMARY KEY, cwd TEXT NOT NULL, title TEXT NOT NULL, git_branch TEXT);",
    (database) => {
      database.run("INSERT INTO threads VALUES (?, ?, ?, ?)", [
        RESUMED,
        workspace,
        "Let's take a look at The Storm promotion",
        "storm-promotion-review",
      ]);
      database.run("INSERT INTO threads VALUES (?, ?, ?, ?)", [
        NEWER,
        workspace,
        "Unrelated newer task",
        null,
      ]);
    },
  );
  return {
    historyPaths,
    runtimePaths: defaultHistoryRuntimePaths(root),
    workspace,
  };
}

function countingCodexSource(counter: { scans: number }): HistorySource {
  const real = createCodexSource();
  return {
    ...real,
    scan: (paths, options) => {
      counter.scans += 1;
      return real.scan(paths, options);
    },
  };
}

function resumedTerminalJson(workspace: string, threadId: string): string {
  return JSON.stringify({
    address: "t9n",
    argv: ["/opt/homebrew/bin/fish", "-l"],
    created_ms: Date.parse("2026-12-09T09:59:00.000Z"),
    cwd: workspace,
    foreground: {
      argv: [
        CODEX_BIN,
        "--no-daemon",
        "-c",
        'tui.theme="catppuccin-latte"',
        "resume",
        threadId,
      ],
      cwd: workspace,
      name: "codex",
      pid: 62_111,
    },
    labels: { "herdr.space": "sp1", "herdr.tab": "tb1", where: "tsmc / 1" },
    status: { app: "codex", state: "idle" },
  });
}

describe("codex resume identity in terminal argv", () => {
  it("reads the resumed thread id from codex argv and ignores other forms", () => {
    const terminal = parseHcTerminalJson(
      resumedTerminalJson("/Users/test/repo", RESUMED),
    );
    expect(terminal.sourceProvider).toBe("codex");
    expect(terminal.promptHash).toBeNull();
    expect(terminal.agentSessionId).toBe(RESUMED);

    expect(
      extractCodexResumeSessionId([
        "codex",
        "exec",
        "resume",
        "-c",
        "model=gpt-5",
        RESUMED.toUpperCase(),
      ]),
    ).toBe(RESUMED);
    expect(extractCodexResumeSessionId(["codex", "resume", "--last"])).toBe(
      null,
    );
    expect(extractCodexResumeSessionId(["codex", "resume"])).toBeNull();
    expect(
      extractCodexResumeSessionId(["codex", "--", "resume", RESUMED]),
    ).toBeNull();
    expect(
      extractCodexResumeSessionId([
        "brim",
        "--provider",
        "codex",
        "--",
        "resume",
        RESUMED,
      ]),
    ).toBe(RESUMED);
    expect(
      extractCodexResumeSessionId(["claude", "--resume", RESUMED]),
    ).toBeNull();
  });
});

describe("codex takeover resolution", () => {
  it("resolves the thread a terminal resumes by id, without a history scan, over newer workspace sessions", async () => {
    const fixture = await writeCodexFixture();
    const counter = { scans: 0 };

    const resolved = await resolveTakeoverSession({
      terminal: parseHcTerminalJson(
        resumedTerminalJson(fixture.workspace, RESUMED),
      ),
      historyPaths: fixture.historyPaths,
      runtimePaths: fixture.runtimePaths,
      sources: [countingCodexSource(counter)],
    });

    expect(counter.scans).toBe(0);
    expect(resolved).toMatchObject({
      sourceProvider: "codex",
      historySource: "codex",
      historyId: null,
      sourceId: `${path.join(fixture.historyPaths.codexDir, "thread_history_1.sqlite")}:${RESUMED}`,
      title: "Let's take a look at The Storm promotion",
      cwd: fixture.workspace,
      gitBranch: "storm-promotion-review",
      createdAt: "2026-11-28T17:40:07.498Z",
      updatedAt: "2026-12-05T07:26:33.858Z",
    });
    expect(resolved.messages.map((message) => message.text)).toEqual([
      "Let's take a look at The Storm promotion",
      "Promotion review notes are ready.",
    ]);
  });

  it("fails loudly when the resumed thread id is absent from Codex thread history", async () => {
    const fixture = await writeCodexFixture();
    const counter = { scans: 0 };
    const missing = "01a2233e-0000-7000-8000-00000000dead";

    await expect(
      resolveTakeoverSession({
        terminal: parseHcTerminalJson(
          resumedTerminalJson(fixture.workspace, missing),
        ),
        historyPaths: fixture.historyPaths,
        runtimePaths: fixture.runtimePaths,
        sources: [countingCodexSource(counter)],
      }),
    ).rejects.toThrow(
      `Terminal t9n is resuming Codex session ${missing}, but no Codex thread history`,
    );
    expect(counter.scans).toBe(0);
  });

  it("matches Codex threads to the workspace through the state database when no id is named", async () => {
    const fixture = await writeCodexFixture();
    const counter = { scans: 0 };

    const resolved = await resolveTakeoverSession({
      cwd: fixture.workspace,
      fromProvider: "codex",
      historyPaths: fixture.historyPaths,
      runtimePaths: fixture.runtimePaths,
      sources: [countingCodexSource(counter)],
    });

    expect(counter.scans).toBe(1);
    expect(resolved.sourceId).toBe(
      `${path.join(fixture.historyPaths.codexDir, "thread_history_1.sqlite")}:${NEWER}`,
    );
    expect(resolved.cwd).toBe(fixture.workspace);
  });

  it("hands off in the thread's recorded workspace when the terminal cwd differs, unless --cwd is explicit", async () => {
    const fixture = await writeCodexFixture();
    const elsewhere = path.join(path.dirname(fixture.workspace), "elsewhere");
    const terminal = parseHcTerminalJson(
      resumedTerminalJson(elsewhere, RESUMED),
    );

    const fromState = await resolveTakeoverSession({
      terminal,
      historyPaths: fixture.historyPaths,
      runtimePaths: fixture.runtimePaths,
    });
    expect(fromState.cwd).toBe(fixture.workspace);

    const explicit = await resolveTakeoverSession({
      cwd: elsewhere,
      terminal,
      historyPaths: fixture.historyPaths,
      runtimePaths: fixture.runtimePaths,
    });
    expect(explicit.cwd).toBe(elsewhere);
  });

  it("lets a newer state database clear an older database's cwd", async () => {
    const fixture = await writeCodexFixture();
    writeDatabase(
      path.join(fixture.historyPaths.codexDir, "state_6.sqlite"),
      "CREATE TABLE threads (id TEXT PRIMARY KEY, cwd TEXT NOT NULL, title TEXT NOT NULL, git_branch TEXT);",
      (database) => {
        database.run("INSERT INTO threads VALUES (?, ?, ?, ?)", [
          NEWER,
          "",
          "Unrelated newer task",
          null,
        ]);
      },
    );

    const resolved = await resolveTakeoverSession({
      cwd: fixture.workspace,
      fromProvider: "codex",
      historyPaths: fixture.historyPaths,
      runtimePaths: fixture.runtimePaths,
    });
    expect(resolved.sourceId).toBe(
      `${path.join(fixture.historyPaths.codexDir, "thread_history_1.sqlite")}:${RESUMED}`,
    );
  });
});
