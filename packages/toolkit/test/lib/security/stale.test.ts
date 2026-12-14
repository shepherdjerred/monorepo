import { rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  bunGitDiffRunner,
  findStalePoints,
  normalizeFilePath,
  resolveGitRepoRoot,
  type GitDiffRunner,
  type StalePointCandidate,
} from "#lib/security/stale.ts";
import { createTempGitRepo, runGit } from "#test/support/security-hub.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

function makePoint(
  overrides: Partial<StalePointCandidate> & { id: string; filePath: string },
): StalePointCandidate {
  return {
    key: `entry_point:${overrides.filePath}`,
    title: `Point ${overrides.id}`,
    submoduleSlug: "api",
    lane: "entry_point",
    status: "verified",
    verifiedCommit: "aaaa1111",
    ...overrides,
  };
}

describe("normalizeFilePath", () => {
  test("normalizes backslashes, leading ./ or /, and duplicate slashes", () => {
    expect(normalizeFilePath(String.raw`./src//routes\auth.ts`)).toBe(
      "src/routes/auth.ts",
    );
    expect(normalizeFilePath("///packages/app/index.ts")).toBe(
      "packages/app/index.ts",
    );
    expect(normalizeFilePath("  src/a.ts  ")).toBe("src/a.ts");
  });
});

describe("findStalePoints (stubbed runner)", () => {
  test("groups by verifiedCommit, matches normalized paths, and ignores non-verified or commitless points", async () => {
    const calls: { commit: string; repoRoot: string }[] = [];
    const runner: GitDiffRunner = async (commit, repoRoot) => {
      calls.push({ commit, repoRoot });
      if (commit === "aaaa1111") {
        return { ok: true, files: ["src/auth.ts", "src/unused.ts"] };
      }
      if (commit === "bbbb2222") {
        return { ok: true, files: ["src/billing.ts"] };
      }
      return { ok: false, reason: "bad object" };
    };

    const points: StalePointCandidate[] = [
      makePoint({
        id: "p1",
        filePath: "./src/auth.ts",
        verifiedCommit: "aaaa1111",
      }),
      makePoint({
        id: "p2",
        filePath: "src/unchanged.ts",
        verifiedCommit: "aaaa1111",
      }),
      makePoint({
        id: "p3",
        filePath: String.raw`src\billing.ts`,
        verifiedCommit: "bbbb2222",
      }),
      makePoint({
        id: "p4",
        filePath: "src/auth.ts",
        status: "unverified",
        verifiedCommit: "aaaa1111",
      }),
      makePoint({
        id: "p5",
        filePath: "src/auth.ts",
        status: "stale",
        verifiedCommit: "aaaa1111",
      }),
      makePoint({
        id: "p6",
        filePath: "src/auth.ts",
        status: "verified",
        verifiedCommit: null,
      }),
      makePoint({
        id: "p7",
        filePath: "src/orphan.ts",
        status: "verified",
        verifiedCommit: "deadbeef",
      }),
    ];

    const result = await findStalePoints(points, "/repo", runner);

    expect(calls).toEqual([
      { commit: "aaaa1111", repoRoot: "/repo" },
      { commit: "bbbb2222", repoRoot: "/repo" },
      { commit: "deadbeef", repoRoot: "/repo" },
    ]);
    expect(result.stalePoints.map((p) => p.id)).toEqual(["p1", "p3"]);
    expect(result.changedFilesByCommit).toEqual({
      aaaa1111: ["src/auth.ts", "src/unused.ts"],
      bbbb2222: ["src/billing.ts"],
    });
    expect(result.unknownCommits).toEqual(["deadbeef"]);
  });

  test("rejects non-hex commit references safely without invoking git flags", async () => {
    const res = await bunGitDiffRunner("--exec=evil", process.cwd());
    expect(res.ok).toBe(false);
  });
});

describe("bunGitDiffRunner (real temp git repo)", () => {
  test("detects files changed between verifiedCommit and HEAD and handles unreachable SHAs", async () => {
    const { repoDir, headSha: firstSha } = await createTempGitRepo(
      "security-stale-",
      {
        "src/auth.ts": "export const v = 1;\n",
        "src/safe.ts": "export const s = 1;\n",
      },
    );
    tempDirs.push(repoDir);

    await writeFile(path.join(repoDir, "src/auth.ts"), "export const v = 2;\n");
    await runGit(repoDir, ["add", "src/auth.ts"]);
    await runGit(repoDir, ["commit", "-m", "modify auth"]);
    const secondSha = await runGit(repoDir, ["rev-parse", "HEAD"]);

    const nestedDir = path.join(repoDir, "src");
    const detectedRoot = await resolveGitRepoRoot(undefined, nestedDir);
    expect(path.basename(detectedRoot)).toBe(path.basename(repoDir));

    const points: StalePointCandidate[] = [
      makePoint({
        id: "touched",
        filePath: "src/auth.ts",
        verifiedCommit: firstSha,
      }),
      makePoint({
        id: "untouched",
        filePath: "src/safe.ts",
        verifiedCommit: firstSha,
      }),
      makePoint({
        id: "fresh",
        filePath: "src/auth.ts",
        verifiedCommit: secondSha,
      }),
      makePoint({
        id: "missing-sha",
        filePath: "src/auth.ts",
        verifiedCommit: "0000000000000000000000000000000000000000",
      }),
    ];

    const result = await findStalePoints(points, repoDir, bunGitDiffRunner);
    expect(result.stalePoints.map((p) => p.id)).toEqual(["touched"]);
    expect(result.changedFilesByCommit[firstSha]).toEqual(["src/auth.ts"]);
    expect(result.changedFilesByCommit[secondSha]).toEqual([]);
    expect(result.unknownCommits).toEqual([
      "0000000000000000000000000000000000000000",
    ]);
  });

  test("marks renamed files stale under their original verified path", async () => {
    const { repoDir, headSha: firstSha } = await createTempGitRepo(
      "security-stale-rename-",
      {
        "src/old-auth.ts":
          "export function verifyToken(token: string) {\n  return token.length > 10;\n}\n",
      },
    );
    tempDirs.push(repoDir);

    await runGit(repoDir, ["mv", "src/old-auth.ts", "src/new-auth.ts"]);
    await runGit(repoDir, ["commit", "-m", "rename auth file"]);

    const points: StalePointCandidate[] = [
      makePoint({
        id: "renamed",
        filePath: "src/old-auth.ts",
        verifiedCommit: firstSha,
      }),
    ];
    const result = await findStalePoints(points, repoDir, bunGitDiffRunner);
    expect(result.stalePoints.map((p) => p.id)).toEqual(["renamed"]);
  });
});
