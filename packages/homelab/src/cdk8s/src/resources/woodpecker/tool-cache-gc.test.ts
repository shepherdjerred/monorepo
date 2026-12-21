import { afterEach, expect, test } from "vitest";
import { mkdir, mkdtemp, readdir, rm, symlink, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { pruneToolCache } from "./tool-cache-gc.ts";

const { join } = nodePath;
const DAY_MS = 24 * 60 * 60 * 1000;

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "ci-tool-cache-gc-test-"));
  roots.push(root);
  return root;
}

test("empty or uninitialized tool cache needs no cleanup", async () => {
  const root = await fixture();
  expect(await pruneToolCache(root)).toEqual({
    removedFiles: 0,
    removedDirs: 0,
    reclaimedBytes: 0,
  });
});

test("prunes files older than retention across xdg, nuget, and bun while preserving roots and fresh files", async () => {
  const root = await fixture();
  const staleDir = join(root, "xdg", "prisma", "old-engine");
  const staleFile = join(staleDir, "engine.bin");
  const nugetFile = join(root, "nuget", "pkg", "1.0.0", "pkg.nupkg");
  const bunFile = join(root, "bun", "install", "cache", "old.tgz");
  const untouchedOther = join(root, "other", "keep.txt");
  await mkdir(staleDir, { recursive: true });
  await mkdir(join(root, "nuget", "pkg", "1.0.0"), { recursive: true });
  await mkdir(join(root, "bun", "install", "cache"), { recursive: true });
  await mkdir(join(root, "other"), { recursive: true });

  await Bun.write(staleFile, "0123456789");
  await Bun.write(nugetFile, "abcde");
  await Bun.write(bunFile, "xyz");
  await Bun.write(untouchedOther, "preserve");

  // Running at `now` keeps freshly created files even if archive extraction
  // backdated mtime (ctime is still `now`).
  const now = Date.now();
  await utimes(
    staleFile,
    (now - 45 * DAY_MS) / 1000,
    (now - 45 * DAY_MS) / 1000,
  );
  expect(await pruneToolCache(root, now)).toEqual({
    removedFiles: 0,
    removedDirs: 0,
    reclaimedBytes: 0,
  });

  // Once 31 days elapse past both mtime and ctime, stale files and now-empty
  // nested directories are removed while top-level xdg/nuget/bun and unknown
  // siblings stay intact.
  const future = now + 31 * DAY_MS;
  await utimes(nugetFile, future / 1000, future / 1000);
  const summary = await pruneToolCache(root, future);
  expect(summary).toEqual({
    removedFiles: 2,
    removedDirs: 4,
    reclaimedBytes: 13,
  });
  expect(await Bun.file(staleFile).exists()).toBe(false);
  expect(await Bun.file(bunFile).exists()).toBe(false);
  expect(await Bun.file(nugetFile).text()).toBe("abcde");
  expect(await Bun.file(untouchedOther).text()).toBe("preserve");
  expect(await readdir(join(root, "xdg"))).toEqual([]);
  expect(await readdir(join(root, "bun"))).toEqual([]);
});

test("never follows or deletes targets of symlinks", async () => {
  const root = await fixture();
  const external = await fixture();
  const externalFile = join(external, "outside.txt");
  await Bun.write(externalFile, "do-not-delete");

  const xdgDir = join(root, "xdg", "links");
  await mkdir(xdgDir, { recursive: true });
  await symlink(external, join(xdgDir, "external-dir"));
  await symlink(externalFile, join(xdgDir, "external-file"));

  const future = Date.now() + 60 * DAY_MS;
  expect(await pruneToolCache(root, future)).toEqual({
    removedFiles: 0,
    removedDirs: 0,
    reclaimedBytes: 0,
  });
  expect(await Bun.file(externalFile).text()).toBe("do-not-delete");
});
