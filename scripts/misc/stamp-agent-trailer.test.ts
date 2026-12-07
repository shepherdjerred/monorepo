import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { validateCommitMessage } from "@shepherdjerred/script-kit/commit-message.ts";
import {
  appendAgentKeyTrailer,
  resolveAgentKey,
  stampCommitMessageFile,
} from "./stamp-agent-trailer.ts";

const repoRoot = path.resolve(import.meta.dirname, "..", "..");
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("resolveAgentKey", () => {
  test("returns null for a human environment with no agent markers", () => {
    expect(
      resolveAgentKey({ HOME: "/Users/jerred", USER: "jerred" }),
    ).toBeNull();
  });

  test("resolves native harness sessions from agent-identity detectNativeSession", () => {
    expect(resolveAgentKey({ CLAUDE_CODE_SESSION_ID: "sess-123" })).toBe(
      "claude-code:sess-123",
    );
    expect(resolveAgentKey({ CODEX_THREAD_ID: "thread-456" })).toBe(
      "codex:thread-456",
    );
    expect(resolveAgentKey({ ANTIGRAVITY_CONVERSATION_ID: "conv-789" })).toBe(
      "antigravity:conv-789",
    );
    expect(resolveAgentKey({ CURSOR_CONVERSATION_ID: "cursor-1" })).toBe(
      "cursor:cursor-1",
    );
  });

  test("prefers explicit AGENT_KEY or TRACKER_ACTOR_KEY over native session detection", () => {
    expect(
      resolveAgentKey({
        AGENT_KEY: "claude-code:explicit",
        CODEX_THREAD_ID: "thread-456",
      }),
    ).toBe("claude-code:explicit");
    expect(
      resolveAgentKey({
        TRACKER_ACTOR_KEY: "codex:tracker-key",
      }),
    ).toBe("codex:tracker-key");
  });

  test("returns null for human explicit keys and misconfigured harness overrides", () => {
    expect(resolveAgentKey({ TRACKER_ACTOR_KEY: "human:jerred" })).toBeNull();
    expect(resolveAgentKey({ AGENT_KEY: "Human:Jerred" })).toBeNull();
    expect(resolveAgentKey({ AGENT_HARNESS: "codex" })).toBeNull();
  });
});

describe("appendAgentKeyTrailer", () => {
  test("appends a new trailer block after a single-line commit subject", () => {
    const result = appendAgentKeyTrailer(
      "feat(dotfiles): wire agent trailer hook\n",
      "claude-code:abc-123",
    );
    expect(result).toBe(
      "feat(dotfiles): wire agent trailer hook\n\nAgent-Key: claude-code:abc-123\n",
    );
  });

  test("appends a new trailer block after a multi-paragraph body", () => {
    const input = [
      "feat(agents): track commits",
      "",
      "Why: link git commits to canonical agent records.",
      "",
      "What:",
      "- stamp Agent-Key trailer via prepare-commit-msg",
      "",
    ].join("\n");
    expect(appendAgentKeyTrailer(input, "codex:t-9")).toBe(
      [
        "feat(agents): track commits",
        "",
        "Why: link git commits to canonical agent records.",
        "",
        "What:",
        "- stamp Agent-Key trailer via prepare-commit-msg",
        "",
        "Agent-Key: codex:t-9",
        "",
      ].join("\n"),
    );
  });

  test("appends directly inside an existing trailer block without an extra blank line", () => {
    const input = [
      "fix(toolkit): preserve trailers",
      "",
      "Fixes trailer placement when Co-Authored-By already exists.",
      "",
      "Co-Authored-By: Alice <alice@example.com>",
      "Signed-off-by: Bob <bob@example.com>",
      "",
    ].join("\n");
    expect(appendAgentKeyTrailer(input, "claude-code:sess-42")).toBe(
      [
        "fix(toolkit): preserve trailers",
        "",
        "Fixes trailer placement when Co-Authored-By already exists.",
        "",
        "Co-Authored-By: Alice <alice@example.com>",
        "Signed-off-by: Bob <bob@example.com>",
        "Agent-Key: claude-code:sess-42",
        "",
      ].join("\n"),
    );
  });

  test("skips merge and squash commit sources", () => {
    const input = "Merge branch 'main' into feature\n";
    expect(appendAgentKeyTrailer(input, "codex:1", "merge")).toBe(input);
    expect(appendAgentKeyTrailer(input, "codex:1", "squash")).toBe(input);
  });

  test("skips when Agent-Key trailer already exists (case-insensitive)", () => {
    const existing = [
      "feat(dotfiles): keep existing trailer",
      "",
      "Co-Authored-By: Alice <alice@example.com>",
      "agent-key: codex:original",
      "",
    ].join("\n");
    expect(appendAgentKeyTrailer(existing, "claude-code:other")).toBe(existing);

    const onlyAgentKey =
      "feat(dotfiles): single trailer\n\nAGENT-KEY: antigravity:orig\n";
    expect(appendAgentKeyTrailer(onlyAgentKey, "codex:other")).toBe(
      onlyAgentKey,
    );
  });

  test("still appends when prose mentions Agent-Key outside a trailer block", () => {
    const input = [
      "docs(dotfiles): document Agent-Key trailer",
      "",
      "This hook stamps lines shaped like",
      "Agent-Key: <harness>:<session>",
      "into agent commits.",
      "",
    ].join("\n");
    expect(appendAgentKeyTrailer(input, "codex:doc-1")).toBe(
      [
        "docs(dotfiles): document Agent-Key trailer",
        "",
        "This hook stamps lines shaped like",
        "Agent-Key: <harness>:<session>",
        "into agent commits.",
        "",
        "Agent-Key: codex:doc-1",
        "",
      ].join("\n"),
    );
  });

  test("inserts trailer before trailing git comments and verbose scissors diff", () => {
    const template = [
      "feat(dotfiles): commit with comments",
      "",
      "# Please enter the commit message for your changes. Lines starting",
      "# with '#' will be ignored, and an empty message aborts the commit.",
      "#",
      "# On branch main",
      "",
    ].join("\n");
    expect(appendAgentKeyTrailer(template, "claude-code:c-1")).toBe(
      [
        "feat(dotfiles): commit with comments",
        "",
        "Agent-Key: claude-code:c-1",
        "",
        "# Please enter the commit message for your changes. Lines starting",
        "# with '#' will be ignored, and an empty message aborts the commit.",
        "#",
        "# On branch main",
        "",
      ].join("\n"),
    );

    const verbose = [
      "feat(dotfiles): verbose commit",
      "",
      "Co-Authored-By: Alice <alice@example.com>",
      "",
      "# Please enter the commit message for your changes.",
      "# ------------------------ >8 ------------------------",
      "# Do not modify or remove the line above.",
      "diff --git a/a.ts b/a.ts",
      "+export const x = 1;",
      "",
    ].join("\n");
    expect(appendAgentKeyTrailer(verbose, "codex:v-1")).toBe(
      [
        "feat(dotfiles): verbose commit",
        "",
        "Co-Authored-By: Alice <alice@example.com>",
        "Agent-Key: codex:v-1",
        "",
        "# Please enter the commit message for your changes.",
        "# ------------------------ >8 ------------------------",
        "# Do not modify or remove the line above.",
        "diff --git a/a.ts b/a.ts",
        "+export const x = 1;",
        "",
      ].join("\n"),
    );
  });

  test("leaves empty commit messages untouched so git still aborts empty commits", () => {
    const emptyTemplate = "\n# Please enter the commit message.\n";
    expect(appendAgentKeyTrailer(emptyTemplate, "codex:1")).toBe(emptyTemplate);
    expect(appendAgentKeyTrailer("   \n", "codex:1")).toBe("   \n");
  });

  test("remains compatible with validateCommitMessage from script-kit", async () => {
    const stamped = appendAgentKeyTrailer(
      [
        "feat(dotfiles): add Agent-Key commit trailer hook",
        "",
        "Why: associate commits with canonical agent sessions.",
        "",
        "# Please enter the commit message for your changes.",
        "",
      ].join("\n"),
      "claude-code:sess-999",
    );
    const validation = await validateCommitMessage(stamped, repoRoot);
    expect(validation).toEqual({ valid: true });
  });
});

describe("stampCommitMessageFile", () => {
  test("does not touch the commit message file for human commits", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "stamp-agent-trailer-"));
    tempDirs.push(dir);
    const msgFile = path.join(dir, "COMMIT_EDITMSG");
    const original = "feat(dotfiles): human commit\n";
    await writeFile(msgFile, original, "utf8");

    const modified = await stampCommitMessageFile(msgFile, "message", {
      HOME: "/Users/jerred",
    });
    expect(modified).toBe(false);
    expect(await readFile(msgFile, "utf8")).toBe(original);
  });

  test("stamps the commit message file for agent commits and is idempotent", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "stamp-agent-trailer-"));
    tempDirs.push(dir);
    const msgFile = path.join(dir, "COMMIT_EDITMSG");
    await writeFile(msgFile, "feat(dotfiles): agent commit\n", "utf8");

    const first = await stampCommitMessageFile(msgFile, "message", {
      CODEX_THREAD_ID: "thread-abc",
    });
    expect(first).toBe(true);
    const afterFirst = await readFile(msgFile, "utf8");
    expect(afterFirst).toBe(
      "feat(dotfiles): agent commit\n\nAgent-Key: codex:thread-abc\n",
    );

    const second = await stampCommitMessageFile(msgFile, "commit", {
      CODEX_THREAD_ID: "thread-abc",
    });
    expect(second).toBe(false);
    expect(await readFile(msgFile, "utf8")).toBe(afterFirst);
  });
});
