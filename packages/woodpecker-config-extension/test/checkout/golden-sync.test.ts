import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readlink,
  rm,
  stat,
  symlink,
  utimes,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  COMPACT_GOLDEN,
  GOLDEN_MARKER,
  syncTree,
} from "#src/checkout/golden.ts";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function trees() {
  const root = await mkdtemp(path.join(tmpdir(), "golden-sync-"));
  directories.push(root);
  const source = path.join(root, "source");
  const target = path.join(root, "target");
  await mkdir(path.join(source, "node_modules", "pkg"), { recursive: true });
  await mkdir(target);
  await Bun.write(path.join(source, "package.json"), '{"name":"golden"}\n');
  await Bun.write(path.join(source, "node_modules", "pkg", "index.js"), "1\n");
  await Bun.write(path.join(source, "build.sh"), "#!/bin/sh\n");
  await chmod(path.join(source, "build.sh"), 0o755);
  return { source, target };
}

const at = (seconds: number) => new Date(seconds * 1000);

async function inode(file: string): Promise<number> {
  const info = await stat(file);
  return info.ino;
}

async function exists(file: string): Promise<boolean> {
  return Bun.file(file).exists();
}

async function text(file: string): Promise<string> {
  return Bun.file(file).text();
}

describe("syncTree", () => {
  test("the RAM sync excludes the compact pack and removes any prior copy", async () => {
    const { source, target } = await trees();
    await Bun.write(path.join(source, COMPACT_GOLDEN, "objects", "new"), "new");
    await Bun.write(path.join(target, COMPACT_GOLDEN, "objects", "old"), "old");
    await Bun.write(path.join(source, ".git", "objects", "full"), "history");
    await Bun.write(path.join(target, GOLDEN_MARKER), "untouched");
    await syncTree(source, target, { omitCompact: true });
    await expect(
      lstat(path.join(target, COMPACT_GOLDEN)),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(await text(path.join(target, ".git", "objects", "full"))).toBe(
      "history",
    );
    expect(await text(path.join(target, GOLDEN_MARKER))).toBe("untouched");
  });

  test("leaves a file that matches by size and time untouched", async () => {
    const { source, target } = await trees();
    await syncTree(source, target);
    const before = await stat(path.join(target, "package.json"));
    await syncTree(source, target);
    const after = await stat(path.join(target, "package.json"));
    // Not rewritten: on ZFS the snapshot keeps sharing its blocks.
    expect(after.ino).toBe(before.ino);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    const script = await stat(path.join(target, "build.sh"));
    expect(script.mode & 0o777).toBe(0o755);
  });

  test("rewrites a file whose content and time changed", async () => {
    const { source, target } = await trees();
    await syncTree(source, target);
    const file = path.join(source, "node_modules", "pkg", "index.js");
    await Bun.write(file, "2 and longer\n");
    await utimes(file, at(1_800_000_000), at(1_800_000_000));
    await syncTree(source, target);
    const copied = path.join(target, "node_modules", "pkg", "index.js");
    expect(await text(copied)).toBe("2 and longer\n");
    const info = await stat(copied);
    expect(info.mtimeMs).toBe(1_800_000_000_000);
  });

  test("deletes what the source no longer has, but never the golden marker", async () => {
    const { source, target } = await trees();
    await mkdir(path.join(target, "dist", "old"), { recursive: true });
    await Bun.write(path.join(target, "dist", "old", "bundle.js"), "stale\n");
    await Bun.write(path.join(target, "removed.txt"), "stale\n");
    await Bun.write(path.join(target, GOLDEN_MARKER), "previous marker\n");
    // The source's own marker is not copied either; the seed writes it last.
    await Bun.write(path.join(source, GOLDEN_MARKER), "source marker\n");
    await syncTree(source, target);
    expect(await exists(path.join(target, "removed.txt"))).toBe(false);
    expect(await exists(path.join(target, "dist", "old", "bundle.js"))).toBe(
      false,
    );
    expect(await text(path.join(target, GOLDEN_MARKER))).toBe(
      "previous marker\n",
    );
  });

  test("copies symlinks as links, and hard links as one file", async () => {
    const { source, target } = await trees();
    await mkdir(path.join(source, "node_modules", ".bin"));
    await symlink(
      "../pkg/index.js",
      path.join(source, "node_modules", ".bin", "pkg"),
    );
    // A dangling link is copied as it is, not dropped or followed.
    await symlink("missing", path.join(source, "dangling"));
    await link(
      path.join(source, "package.json"),
      path.join(source, "package.copy.json"),
    );
    await syncTree(source, target);
    const binary = path.join(target, "node_modules", ".bin", "pkg");
    const binaryInfo = await lstat(binary);
    expect(binaryInfo.isSymbolicLink()).toBe(true);
    expect(await readlink(binary)).toBe("../pkg/index.js");
    expect(await readlink(path.join(target, "dangling"))).toBe("missing");
    expect(await inode(path.join(target, "package.copy.json"))).toBe(
      await inode(path.join(target, "package.json")),
    );
    // A symlink replaced by a file in the source becomes that file.
    await rm(path.join(source, "dangling"));
    await Bun.write(path.join(source, "dangling"), "now a file\n");
    await syncTree(source, target);
    const replaced = await lstat(path.join(target, "dangling"));
    expect(replaced.isFile()).toBe(true);
  });

  test("fails loudly when rsync does", async () => {
    const { target } = await trees();
    await expect(
      syncTree(path.join(target, "does-not-exist"), target),
    ).rejects.toThrow(/rsync .* exited [1-9]/u);
  });
});
