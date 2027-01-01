import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, test } from "vitest";
import { DATA_DIR } from "./config.ts";
import {
  hasProblemsList,
  readAllProblems,
  readAllProblemsIfExists,
  readProblemsList,
  writeAllProblems,
  writeProblemsList,
} from "./data-archive.ts";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "leetcode-archive-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("data-archive", () => {
  test("round-trips problems-list.json.gz", async () => {
    const dir = await makeTempDir();
    expect(await hasProblemsList(dir)).toBe(false);

    const sampleList = [
      { titleSlug: "two-sum", title: "Two Sum", difficulty: "Easy" },
      {
        titleSlug: "add-two-numbers",
        title: "Add Two Numbers",
        difficulty: "Medium",
      },
    ];

    await writeProblemsList(sampleList, dir, 4);
    expect(await hasProblemsList(dir)).toBe(true);
    expect(await readProblemsList(dir)).toEqual(sampleList);
  });

  test("round-trips sharded problems deterministically and cleans stale shards", async () => {
    const dir = await makeTempDir();
    const input = new Map<string, unknown>([
      ["zebra", { questionId: 3, titleSlug: "zebra" }],
      ["alpha", { questionId: 1, titleSlug: "alpha" }],
      ["middle", { questionId: 2, titleSlug: "middle" }],
    ]);

    const threeShards = await writeAllProblems(input, dir, {
      shardCount: 3,
      level: 1,
    });
    expect(threeShards).toHaveLength(3);

    const loadedThree = await readAllProblems(dir);
    expect([...loadedThree.keys()]).toEqual(["alpha", "middle", "zebra"]);
    expect(loadedThree.get("middle")).toEqual({
      questionId: 2,
      titleSlug: "middle",
    });

    // Shrinking shardCount removes stale shard files.
    const twoShards = await writeAllProblems(input, dir, {
      shardCount: 2,
      level: 1,
    });
    expect(twoShards).toHaveLength(2);
    const loadedTwo = await readAllProblems(dir);
    expect([...loadedTwo.entries()]).toEqual([...loadedThree.entries()]);
  });

  test("readAllProblemsIfExists returns empty map when no shards exist", async () => {
    const dir = await makeTempDir();
    const emptyDirProblems = await readAllProblemsIfExists(dir);
    expect(emptyDirProblems.size).toBe(0);
    const missingDirProblems = await readAllProblemsIfExists(
      path.join(dir, "missing"),
    );
    expect(missingDirProblems.size).toBe(0);
  });

  test("readAllProblems fails loudly when no shards exist", async () => {
    const dir = await makeTempDir();
    await expect(readAllProblems(dir)).rejects.toThrow(
      /No problem archive shards/,
    );
  });

  test("readAllProblems fails loudly on duplicate slugs across shards", async () => {
    const dir = await makeTempDir();
    const payload = gzipSync(
      Buffer.from(JSON.stringify({ "two-sum": { questionId: 1 } }), "utf8"),
    );
    await writeFile(path.join(dir, "problems-0.json.gz"), payload);
    await writeFile(path.join(dir, "problems-1.json.gz"), payload);

    await expect(readAllProblems(dir)).rejects.toThrow(
      /Duplicate problem slug/,
    );
  });

  test("committed repository archives decompress cleanly with full record counts", async () => {
    expect(await hasProblemsList(DATA_DIR)).toBe(true);
    const list = await readProblemsList(DATA_DIR);
    expect(Array.isArray(list)).toBe(true);
    if (!Array.isArray(list)) throw new TypeError("expected array");
    expect(list.length).toBe(3879);

    const problems = await readAllProblems(DATA_DIR);
    expect(problems.size).toBe(3879);
    expect(problems.has("two-sum")).toBe(true);
  });
});
