import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { expect, test } from "vitest";

import {
  fetchReleaseTarget,
  openRefinerCheckout,
  openReleaseHistory,
} from "./release-history.ts";

async function git(root: string, ...args: string[]): Promise<string> {
  const output = await Bun.$`git -C ${root} ${args}`.quiet().text();
  return output.trim();
}

const changelog = "packages/webring/CHANGELOG.md";
const manifest = ".release-please-manifest.json";
const releaseBranch = "release-please--branches--main";

test("the refiner checks out only the manifest and changelogs and can diff package history", async () => {
  const origin = await mkdtemp(path.join(tmpdir(), "refiner-origin-"));
  try {
    const repository = pathToFileURL(origin).href;
    await git(origin, "init", "--quiet", "--initial-branch=main");
    await git(origin, "config", "uploadpack.allowFilter", "true");
    await git(origin, "config", "user.name", "fixture");
    await git(origin, "config", "user.email", "fixture@example.com");
    await git(origin, "remote", "add", "origin", repository);
    await mkdir(path.join(origin, "packages/webring"), { recursive: true });
    await Bun.write(path.join(origin, "unrelated"), "never needed");
    const source = path.join(origin, "packages/webring/source.ts");
    await Bun.write(source, "before");
    await git(origin, "add", "unrelated", "packages/webring/source.ts");
    await git(origin, "commit", "--quiet", "-m", "initial");
    await git(origin, "tag", "webring-v1.0.0");
    await git(origin, "tag", "unrelated-v1");
    await git(origin, "branch", "unrelated");
    await Bun.write(source, "after");
    await git(origin, "commit", "-am", "package change");
    await git(origin, "checkout", "-b", releaseBranch);
    await Bun.write(path.join(origin, changelog), "## [2.0.0]");
    await Bun.write(
      path.join(origin, manifest),
      '{"packages/webring":"2.0.0"}',
    );
    await git(origin, "add", changelog, manifest);
    await git(origin, "commit", "-m", "draft notes");
    const expectedHead = await git(origin, "rev-parse", "HEAD");
    const unrelatedBlob = await git(origin, "rev-parse", "HEAD:unrelated");
    const history = await openReleaseHistory(origin);
    try {
      const main = await fetchReleaseTarget(history.path);
      const input = { history: history.path, repository, env: {} };
      await expect(
        openRefinerCheckout({ ...input, expectedHead: main }),
      ).rejects.toThrow("Release PR head moved");
      const checkout = await openRefinerCheckout({ ...input, expectedHead });
      const root = checkout.path;
      try {
        expect(await git(root, "rev-parse", "HEAD")).toBe(expectedHead);
        expect(await git(root, "rev-parse", "origin/main")).toBe(main);
        expect(await git(root, "tag", "--list")).toBe("webring-v1.0.0");
        expect(await git(root, "branch", "-r")).not.toContain("unrelated");
        expect(await git(root, "status", "--porcelain")).toBe("");
        expect(await Bun.file(path.join(root, changelog)).text()).toBe(
          "## [2.0.0]",
        );
        expect(await Bun.file(path.join(root, manifest)).exists()).toBe(true);
        expect(await Bun.file(path.join(root, "unrelated")).exists()).toBe(
          false,
        );
        expect(
          await Bun.file(
            path.join(root, "packages/webring/source.ts"),
          ).exists(),
        ).toBe(false);
        const diff = await git(
          root,
          "diff",
          "webring-v1.0.0..origin/main",
          "--",
          "packages/webring",
        );
        expect(diff).toContain("-before");
        expect(diff).toContain("+after");
        const objects = await git(
          root,
          "rev-list",
          "--objects",
          "--all",
          "--missing=print",
        );
        expect(objects).toContain(`?${unrelatedBlob}`);
      } finally {
        await checkout.cleanup();
      }
      expect(await Bun.file(path.join(root, manifest)).exists()).toBe(false);
    } finally {
      await history.cleanup();
    }
  } finally {
    await rm(origin, { recursive: true, force: true });
  }
});
