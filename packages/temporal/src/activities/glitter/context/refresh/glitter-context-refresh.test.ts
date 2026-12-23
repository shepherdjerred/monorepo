import { describe, expect, test, vi } from "vitest";
import { GlitterContextRefreshInputSchema } from "./glitter-context-refresh.ts";
import { submitGlitterContextRefreshPr } from "./glitter-context-refresh-submit.ts";
import { validateRefreshClone } from "./glitter-context-refresh-validate.ts";
import { shouldFailRefreshRun } from "./glitter-context-refresh-state.ts";
import {
  glitterContextProposalChecksum,
  glitterContextRunIdentity,
} from "./glitter-context-refresh-identity.ts";

describe("Glitter context proposal checksum", () => {
  test("is stable across changed-file ordering and changes with file bytes", () => {
    const first = glitterContextProposalChecksum([
      { path: "b.json", bytes: new TextEncoder().encode("two") },
      { path: "a.json", bytes: new TextEncoder().encode("one") },
    ]);
    const reordered = glitterContextProposalChecksum([
      { path: "a.json", bytes: new TextEncoder().encode("one") },
      { path: "b.json", bytes: new TextEncoder().encode("two") },
    ]);
    const changed = glitterContextProposalChecksum([
      { path: "a.json", bytes: new TextEncoder().encode("changed") },
      { path: "b.json", bytes: new TextEncoder().encode("two") },
    ]);

    expect(first).toBe(reordered);
    expect(changed).not.toBe(first);
  });

  test("distinguishes a deletion from an empty file", () => {
    expect(
      glitterContextProposalChecksum([{ path: "a.json", bytes: null }]),
    ).not.toBe(
      glitterContextProposalChecksum([
        { path: "a.json", bytes: new Uint8Array() },
      ]),
    );
  });
});

describe("Glitter context activity retry identity", () => {
  test("derives a stable temp directory and branch from the workflow run ID", () => {
    const runId = "00000000-0000-4000-8000-000000000123";

    expect(glitterContextRunIdentity(runId)).toEqual(
      glitterContextRunIdentity(runId),
    );
    expect(glitterContextRunIdentity(runId)).toEqual({
      runId,
      tempDir: `/tmp/glitter-context-refresh-${runId}`,
      branch: `chore/glitter-context-refresh-${runId}`,
    });
  });
});

describe("Glitter context snapshot pin input", () => {
  test("requires a complete immutable snapshot identity", () => {
    const snapshotId = "00000000-0000-4000-8000-000000000001";
    const snapshotSha256 = "a".repeat(64);

    expect(
      GlitterContextRefreshInputSchema.parse({
        dryRun: true,
        snapshot: { snapshotId, snapshotSha256 },
      }),
    ).toEqual({
      dryRun: true,
      maxEstimatedCostUsd: 10,
      snapshot: { snapshotId, snapshotSha256 },
    });
    expect(() =>
      GlitterContextRefreshInputSchema.parse({
        dryRun: true,
        snapshot: { snapshotId },
      }),
    ).toThrow();
    expect(() =>
      GlitterContextRefreshInputSchema.parse({
        dryRun: true,
        snapshot: { snapshotSha256 },
      }),
    ).toThrow();
  });
});

describe("Glitter refresh run outcome", () => {
  test("ships a partial refresh but fails when nobody was refreshed", () => {
    // One person skipped out of three is worth a PR — the other two are real
    // work that used to be discarded when a single chunk failed.
    expect(shouldFailRefreshRun({ candidateCount: 3, refreshedCount: 2 })).toBe(
      false,
    );
    // Everyone failing means the cause is systemic, not one person's corpus.
    expect(shouldFailRefreshRun({ candidateCount: 3, refreshedCount: 0 })).toBe(
      true,
    );
    // Nobody was eligible this week: a legitimate no-op, not a failure.
    expect(shouldFailRefreshRun({ candidateCount: 0, refreshedCount: 0 })).toBe(
      false,
    );
  });
});

describe("Glitter refresh clone validation", () => {
  test("runs package checks via turbo from the repo root so workspace deps build first", async () => {
    const calls: { args: readonly string[]; cwd: string | undefined }[] = [];
    await validateRefreshClone("/tmp/glitter-clone", (args, options) => {
      calls.push({ args, cwd: options?.cwd });
      return Promise.resolve("");
    });

    expect(calls).toEqual([
      {
        args: ["bun", "run", "scripts/generate.ts"],
        cwd: "/tmp/glitter-clone/packages/glitter-context",
      },
      {
        args: [
          "bunx",
          "--no-install",
          "oxfmt",
          "--write",
          "data",
          "src/generated-data.ts",
        ],
        cwd: "/tmp/glitter-clone/packages/glitter-context",
      },
      {
        args: [
          "bunx",
          "--no-install",
          "turbo",
          "run",
          "typecheck",
          "test",
          "lint",
          "build",
          "--concurrency=1",
          "--filter=@shepherdjerred/glitter-context",
        ],
        cwd: "/tmp/glitter-clone",
      },
    ]);
  });
});

describe("Glitter refresh Merge Queue submission", () => {
  test("submits created PR as the glitter-context producer and preserves PR on transient failure", async () => {
    const submit = vi.fn(async () => true);
    const prUrl = "https://github.com/shepherdjerred/monorepo/pull/6800";
    const commitHash = "a".repeat(40);
    const githubToken = "ghs_glitter_test";

    await expect(
      submitGlitterContextRefreshPr({ prUrl, commitHash, githubToken }, submit),
    ).resolves.toBe(true);
    expect(submit).toHaveBeenCalledWith({
      producer: "glitter-context",
      pr: prUrl,
      githubToken,
      headSha: commitHash,
    });

    const failingSubmit = vi.fn(async () => {
      throw new Error("Hub unavailable (503)");
    });
    await expect(
      submitGlitterContextRefreshPr(
        { prUrl, commitHash, githubToken },
        failingSubmit,
      ),
    ).resolves.toBe(false);
  });
});
