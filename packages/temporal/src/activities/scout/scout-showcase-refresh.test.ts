import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, test } from "vitest";
import {
  SHOWCASE_ASSET_INDEX_PATH,
  findExistingShowcasePr,
  showcaseBranchName,
  showcaseContentHash,
} from "./scout-showcase-refresh.ts";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(`${tmpdir()}/scout-showcase-refresh-test-`);
  temporaryDirectories.push(dir);
  return dir;
}

describe("showcaseBranchName", () => {
  test("prefixes the deterministic content hash", () => {
    expect(showcaseBranchName("0123456789ab")).toBe(
      "chore/scout-showcase-refresh-0123456789ab",
    );
  });
});

describe("showcaseContentHash", () => {
  test("ignores generatedAt changes in the asset index", async () => {
    const repoDir = await makeTempDir();
    const pngPath =
      "packages/scout-for-lol/packages/frontend/public/generated/scout-showcase/report-graph.png";
    await Bun.write(`${repoDir}/${pngPath}`, new Uint8Array([1, 2, 3, 4]), {
      createPath: true,
    });
    const baseIndex = {
      version: 1,
      generatedAt: "2026-11-30T18:01:00.000Z",
      assets: [{ id: "report-graph", byteLength: 4 }],
    };
    await Bun.write(
      `${repoDir}/${SHOWCASE_ASSET_INDEX_PATH}`,
      `${JSON.stringify(baseIndex, null, 2)}\n`,
      { createPath: true },
    );

    const hashA = await showcaseContentHash(repoDir, [
      SHOWCASE_ASSET_INDEX_PATH,
      pngPath,
    ]);

    await Bun.write(
      `${repoDir}/${SHOWCASE_ASSET_INDEX_PATH}`,
      `${JSON.stringify(
        { ...baseIndex, generatedAt: "2026-12-07T18:01:21.069Z" },
        null,
        2,
      )}\n`,
    );
    // Also verify input path order invariance.
    const hashB = await showcaseContentHash(repoDir, [
      pngPath,
      SHOWCASE_ASSET_INDEX_PATH,
    ]);

    expect(hashA).toMatch(/^[0-9a-f]{12}$/);
    expect(hashB).toBe(hashA);
  });

  test("changes when PNG bytes or asset index entries change", async () => {
    const repoDir = await makeTempDir();
    const pngPath =
      "packages/scout-for-lol/packages/frontend/public/generated/scout-showcase/report-graph.png";
    await Bun.write(`${repoDir}/${pngPath}`, new Uint8Array([1, 2, 3, 4]), {
      createPath: true,
    });
    await Bun.write(
      `${repoDir}/${SHOWCASE_ASSET_INDEX_PATH}`,
      `${JSON.stringify({ version: 1, generatedAt: "2026-12-01T00:00:00.000Z", assets: [{ id: "report-graph", byteLength: 4 }] })}\n`,
      { createPath: true },
    );
    const hashInitial = await showcaseContentHash(repoDir, [
      pngPath,
      SHOWCASE_ASSET_INDEX_PATH,
    ]);

    await Bun.write(`${repoDir}/${pngPath}`, new Uint8Array([1, 2, 3, 5]));
    const hashModifiedPng = await showcaseContentHash(repoDir, [
      pngPath,
      SHOWCASE_ASSET_INDEX_PATH,
    ]);
    expect(hashModifiedPng).not.toBe(hashInitial);

    await rm(`${repoDir}/${pngPath}`);
    const hashDeletedPng = await showcaseContentHash(repoDir, [
      pngPath,
      SHOWCASE_ASSET_INDEX_PATH,
    ]);
    expect(hashDeletedPng).not.toBe(hashModifiedPng);
  });
});

describe("findExistingShowcasePr", () => {
  const branch = "chore/scout-showcase-refresh-deadbeef1234";
  const baseArgs = {
    repoDir: tmpdir(),
    repoSlug: "shepherdjerred/monorepo",
    mainBranch: "main",
    branch,
    token: "test-token",
    resolveAppSlug: async () => "long-summer-intern",
  };

  function makePr(overrides: Partial<Record<string, unknown>> = {}) {
    return {
      state: "CLOSED",
      title: "chore(scout-for-lol): refresh marketing showcase assets",
      url: "https://github.com/shepherdjerred/monorepo/pull/5877",
      baseRefName: "main",
      headRefName: branch,
      isCrossRepository: false,
      author: { is_bot: true, login: "app/long-summer-intern" },
      ...overrides,
    };
  }

  test("returns closed for an unmerged closed bot PR on the content-hashed branch", async () => {
    let seenCommand: string[] = [];
    const found = await findExistingShowcasePr({
      ...baseArgs,
      run: async (command) => {
        seenCommand = command;
        return JSON.stringify([makePr({ state: "CLOSED" })]);
      },
    });

    expect(seenCommand).toContain("--state");
    expect(seenCommand).toContain("all");
    expect(seenCommand).toContain("--head");
    expect(seenCommand).toContain(branch);
    expect(found).toEqual({
      state: "closed",
      url: "https://github.com/shepherdjerred/monorepo/pull/5877",
    });
  });

  test("prefers an open bot PR over a closed one", async () => {
    const found = await findExistingShowcasePr({
      ...baseArgs,
      run: async () =>
        JSON.stringify([
          makePr({
            state: "CLOSED",
            url: "https://github.com/shepherdjerred/monorepo/pull/5530",
          }),
          makePr({
            state: "OPEN",
            url: "https://github.com/shepherdjerred/monorepo/pull/5877",
          }),
        ]),
    });

    expect(found).toEqual({
      state: "open",
      url: "https://github.com/shepherdjerred/monorepo/pull/5877",
    });
  });

  test("ignores merged PRs and unauthenticated/fork/mismatched PRs", async () => {
    const found = await findExistingShowcasePr({
      ...baseArgs,
      run: async () =>
        JSON.stringify([
          makePr({ state: "MERGED" }),
          makePr({ state: "CLOSED", isCrossRepository: true }),
          makePr({ state: "CLOSED", baseRefName: "other" }),
          makePr({
            state: "CLOSED",
            author: { is_bot: false, login: "long-summer-intern" },
          }),
          makePr({
            state: "CLOSED",
            author: { is_bot: true, login: "app/other-bot" },
          }),
        ]),
    });

    expect(found).toBeUndefined();
  });
});
