import { afterEach, expect, test } from "vitest";
import { mkdir, mkdtemp, readdir, rm, symlink, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { collectSourceCache } from "./source-cache-gc.ts";
const { join } = nodePath;

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true });
  }
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "ci-source-gc-test-"));
  roots.push(root);
  return root;
}
async function entry(root: string, sha: string, touched: number) {
  const path = join(root, "v1", "a".repeat(64), sha.repeat(40));
  await mkdir(path, { recursive: true });
  await Bun.write(join(path, "objects"), "1234567890");
  await Bun.write(join(path, "manifest.json"), "");
  await utimes(path, touched / 1000, touched / 1000);
  return path;
}
test("fresh volumes need no cleanup; retention and capacity evict oldest entries", async () => {
  const root = await fixture();
  expect(await collectSourceCache(root)).toEqual({
    removed: 0,
    abandoned: 0,
    retainedBytes: 0,
  });
  const now = Date.now();
  await entry(root, "1", now - 8 * 24 * 60 * 60 * 1000);
  await entry(root, "2", now - 1000);
  const newest = await entry(root, "3", now);
  expect(await collectSourceCache(root, now, 10)).toEqual({
    removed: 2,
    abandoned: 0,
    retainedBytes: 10,
  });
  expect(await Bun.file(join(newest, "objects")).text()).toBe("1234567890");
});
test("unexpected names and symlinks fail before deleting a target", async () => {
  const root = await fixture();
  const path = await entry(root, "1", Date.now());
  await symlink(root, join(path, "outside"));
  await expect(collectSourceCache(root, Date.now(), 0)).rejects.toThrow(
    "symlinks",
  );
  expect(await Bun.file(join(path, "objects")).text()).toBe("1234567890");
});

test("abandoned copies and manifest-less snapshots go whatever their age or the target", async () => {
  const root = await fixture();
  const now = Date.now();
  const kept = await entry(root, "1", now);
  // A writer killed mid-copy leaves its reservation behind, which the
  // checkout's admission survey counts at the snapshot's full size.
  const killed = join(
    root,
    "v1",
    "a".repeat(64),
    `${"2".repeat(40)}.tmp-${crypto.randomUUID()}`,
  );
  await mkdir(killed, { recursive: true });
  await Bun.write(
    join(killed, "reservation.json"),
    JSON.stringify({ bytes: 1_247_308_780 }),
  );
  // A collection interrupted mid-delete can leave a snapshot without its manifest.
  const interrupted = await entry(root, "3", now);
  await rm(join(interrupted, "manifest.json"));
  expect(await collectSourceCache(root, now, 1024 ** 3)).toEqual({
    removed: 0,
    abandoned: 2,
    retainedBytes: 10,
  });
  expect(await readdir(join(root, "v1", "a".repeat(64)))).toEqual([
    "1".repeat(40),
  ]);
  expect(await Bun.file(join(kept, "objects")).text()).toBe("1234567890");
});
