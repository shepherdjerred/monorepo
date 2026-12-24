import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { applyHermeticGitEnv } from "../../lib/test-git.ts";
import { createGitFixture, type GitFixture } from "./git-fixture.ts";
import {
  formatReceipt,
  parseCommitMessage,
  workingTreeHash,
} from "./receipt.ts";

const HASH = "0123456789abcdef0123";
const OTHER = "f".repeat(20);

describe("receipt trailers", () => {
  test("round-trips a receipt with sorted tasks", () => {
    const line = formatReceipt(
      new Map([
        ["@x/b#test:extended", HASH],
        ["//#test:extended", OTHER],
      ]),
    );
    expect(line).toBe(
      `Extended-Verified: tasks=//#test:extended@${OTHER},@x/b#test:extended@${HASH} result=passed`,
    );
    expect(parseCommitMessage(`feat(x): y\n\nBody.\n\n${line}\n`)).toEqual({
      receipts: [
        new Map([
          ["//#test:extended", OTHER],
          ["@x/b#test:extended", HASH],
        ]),
      ],
      waivers: [],
      malformed: [],
    });
  });

  test("reads waivers and reports unreadable lines", () => {
    const parsed = parseCommitMessage(
      [
        "feat(x): y",
        "",
        "Extended-Waived: needs a GPU",
        "Extended-Waived:   ",
        `Extended-Verified: tree=${"a".repeat(40)} steps=a#t result=passed`,
        `Extended-Verified: tasks=a#t@${HASH} result=failed`,
        `Extended-Verified: tasks=a#t@${HASH}`,
        "Extended-Verified: tasks=a#t@short result=passed",
        `Extended-Verified: tasks=a#t@${HASH},b#t result=passed`,
        `Extended-Verified: tasks=a#t@${HASH}, result=passed`,
        "Extended-Verified: tasks= result=passed",
        `Extended-Verified: tasks=a#t@${HASH} result=passed extra`,
        `Extended-Verified: tasks=a#t@${HASH} result=passed x=y`,
        "Extended-Verified:",
      ].join("\n"),
    );
    expect(parsed.receipts).toEqual([]);
    expect(parsed.waivers).toEqual(["needs a GPU"]);
    expect(parsed.malformed).toHaveLength(11);
  });
});

describe("workingTreeHash", () => {
  let fixture: GitFixture;
  let restore: (() => void) | undefined;

  beforeAll(async () => {
    fixture = await createGitFixture({
      "a.txt": "a\n",
      ".gitignore": "*.log\n",
    });
    restore = applyHermeticGitEnv(fixture.root);
  });

  afterAll(async () => {
    restore?.();
    await fixture.remove();
  });

  test("matches HEAD's tree on a clean checkout", async () => {
    expect(await workingTreeHash(fixture.root)).toBe(
      fixture.git("rev-parse", "HEAD^{tree}"),
    );
  });

  test("includes edits and untracked files, not ignored ones, and leaves the index alone", async () => {
    const indexPath = path.join(fixture.root, ".git", "index");
    const indexBefore = await readFile(indexPath);
    await fixture.put("debug.log", "ignored\n");
    expect(await workingTreeHash(fixture.root)).toBe(
      fixture.git("rev-parse", "HEAD^{tree}"),
    );
    await fixture.put("b.txt", "b\n");
    const dirty = await workingTreeHash(fixture.root);
    expect(dirty).not.toBe(fixture.git("rev-parse", "HEAD^{tree}"));
    expect(await readFile(indexPath)).toEqual(indexBefore);
    expect(fixture.git("status", "--porcelain")).toContain("?? b.txt");
    fixture.commit("add b");
    expect(fixture.git("rev-parse", "HEAD^{tree}")).toBe(dirty);
  });
});
