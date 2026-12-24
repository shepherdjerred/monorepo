import { createHash } from "node:crypto";
import { access } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createScratchWorkspace } from "#activities/remediation/codex-pr-remediation-git.ts";
import { runCommand } from "#activities/scout/scout-season-refresh-git.ts";
import { expect, test, vi } from "vitest";
import { withRenovatePublicationCheckout } from "./bundle-publication-checkout.ts";
import { BUNDLE_DIFF_OPTIONS, readBundleDiff } from "./bundle-verify.ts";

const rendered = "publication preserves the final spaces  \n";
const binary = new Uint8Array([0, 255, 19, 202, 128]);
const changedFiles = ["asset.bin", "release.txt"];

function digest(patch: string): string {
  return createHash("sha256").update(patch).digest("hex");
}

async function publicationFixture(
  onCleanup: (cleanup: () => Promise<void>) => void,
) {
  const { cleanup, repoDir, tempDir } = await createScratchWorkspace(
    "renovate-publication-test",
  );
  onCleanup(cleanup);
  await runCommand(["git", "init", "--initial-branch=main", repoDir], {
    cwd: tempDir,
  });
  await Bun.write(`${repoDir}/asset.bin`, Uint8Array.of(0, 23));
  await Bun.write(`${repoDir}/release.txt`, "previous\n");
  await runCommand(["git", "add", "--", ...changedFiles], { cwd: repoDir });
  await runCommand(
    [
      "git",
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "-m",
      "Fixture main",
    ],
    { cwd: repoDir },
  );
  const baseSha = await runCommand(["git", "rev-parse", "HEAD"], {
    cwd: repoDir,
  });
  await Bun.write(`${repoDir}/asset.bin`, binary);
  await Bun.write(`${repoDir}/release.txt`, rendered);
  const patch = await readBundleDiff(repoDir, changedFiles, runCommand);
  return {
    baseSha,
    changedFiles,
    diffSha256: digest(patch),
    patch,
    repoUrl: pathToFileURL(repoDir).href,
    signal: new AbortController().signal,
  };
}

test("rebuilds an exact text and binary patch and cleans the checkout after use", async ({
  onTestFinished,
}) => {
  const input = await publicationFixture(onTestFinished);
  expect(input.patch).toContain("GIT binary patch");
  expect(input.patch).toMatch(
    /\+publication preserves the final spaces {2}\n$/u,
  );

  const checkoutDir = await withRenovatePublicationCheckout(
    input,
    async ({ repoDir, tempDir }) => {
      expect(await Bun.file(`${repoDir}/release.txt`).text()).toBe(rendered);
      expect(await Bun.file(`${repoDir}/asset.bin`).bytes()).toEqual(binary);
      expect(
        await readBundleDiff(repoDir, input.changedFiles, runCommand),
      ).toBe(input.patch);
      await runCommand(["git", "add", "--", ...input.changedFiles], {
        cwd: repoDir,
      });
      await runCommand(
        [
          "git",
          "-c",
          "user.name=Fixture",
          "-c",
          "user.email=fixture@example.test",
          "commit",
          "-m",
          "Verified publication fixture",
        ],
        { cwd: repoDir },
      );
      const committed = await runCommand(
        ["git", "diff", ...BUNDLE_DIFF_OPTIONS, input.baseSha, "HEAD", "--"],
        { cwd: repoDir, trimStdout: false },
      );
      expect(digest(committed)).toBe(input.diffSha256);
      return tempDir;
    },
  );
  expect(checkoutDir).toBeTypeOf("string");
  if (checkoutDir === undefined)
    throw new Error("Missing publication checkout");
  await expect(access(checkoutDir)).rejects.toMatchObject({ code: "ENOENT" });
});

test("keeps the verified base and exact patch after main moves", async ({
  onTestFinished,
}) => {
  const input = await publicationFixture(onTestFinished);
  const repo = { cwd: fileURLToPath(input.repoUrl) };
  await Bun.write(`${repo.cwd}/unrelated.txt`, "later main\n");
  await runCommand(["git", "add", "--", "unrelated.txt"], repo);
  await runCommand(
    [
      "git",
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "-m",
      "Later main",
    ],
    repo,
  );
  expect(await runCommand(["git", "rev-parse", "HEAD"], repo)).not.toBe(
    input.baseSha,
  );
  await withRenovatePublicationCheckout(input, async ({ repoDir }) => {
    expect(
      await runCommand(["git", "rev-parse", "HEAD"], { cwd: repoDir }),
    ).toBe(input.baseSha);
    expect(await Bun.file(`${repoDir}/unrelated.txt`).exists()).toBe(false);
    expect(await readBundleDiff(repoDir, input.changedFiles, runCommand)).toBe(
      input.patch,
    );
  });
});

test("does not publish when the verified base cannot be fetched", async ({
  onTestFinished,
}) => {
  const input = await publicationFixture(onTestFinished);
  const callback = vi.fn();
  await expect(
    withRenovatePublicationCheckout(
      { ...input, baseSha: "0".repeat(40) },
      callback,
    ),
  ).rejects.toThrow("renovate-publication-fetch");
  expect(callback).not.toHaveBeenCalled();
});

test("rejects wrong hash, changed paths, and a noncanonical patch before publication", async ({
  onTestFinished,
}) => {
  const input = await publicationFixture(onTestFinished);
  const callback = vi.fn();

  await expect(
    withRenovatePublicationCheckout(
      { ...input, diffSha256: "0".repeat(64) },
      callback,
    ),
  ).rejects.toThrow("patch digest");
  await expect(
    withRenovatePublicationCheckout(
      { ...input, changedFiles: ["release.txt"] },
      callback,
    ),
  ).rejects.toThrow("paths differ");

  const patch = `${input.patch}\n`;
  await expect(
    withRenovatePublicationCheckout(
      { ...input, patch, diffSha256: digest(patch) },
      callback,
    ),
  ).rejects.toThrow("diff differs");
  expect(callback).not.toHaveBeenCalled();
});
