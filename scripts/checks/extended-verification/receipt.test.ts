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

const TREE = "0123456789abcdef0123456789abcdef01234567";

describe("receipt trailers", () => {
  test("round-trips a receipt with sorted steps", () => {
    const line = formatReceipt({
      tree: TREE,
      steps: ["b#test:extended", "//#test:extended"],
    });
    expect(line).toBe(
      `Extended-Verified: tree=${TREE} steps=//#test:extended,b#test:extended result=passed`,
    );
    expect(parseCommitMessage(`feat(x): y\n\nBody.\n\n${line}\n`)).toEqual({
      receipts: [
        { tree: TREE, steps: ["//#test:extended", "b#test:extended"] },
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
        `Extended-Verified: tree=${TREE} steps=a result=failed`,
        "Extended-Verified: tree=short steps=a result=passed",
        `Extended-Verified: tree=${TREE} result=passed`,
        `Extended-Verified: tree=${TREE} steps= result=passed`,
        `Extended-Verified: tree=${TREE} steps=a result=passed extra`,
        `Extended-Verified: tree=${TREE} steps=a result=passed x=y`,
      ].join("\n"),
    );
    expect(parsed.receipts).toEqual([]);
    expect(parsed.waivers).toEqual(["needs a GPU"]);
    expect(parsed.malformed).toHaveLength(7);
  });

  test("accepts SHA-256 tree ids", () => {
    const tree = "f".repeat(64);
    expect(
      parseCommitMessage(formatReceipt({ tree, steps: ["a"] })).receipts,
    ).toEqual([{ tree, steps: ["a"] }]);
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
