import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { rewriteObservably } from "./rewrite-observably.ts";

/**
 * A filesystem that stamps mtime from a clock that advances only every
 * `tickWrites` writes, as ZFS does when several writes land in one tick.
 */
function coarseTickFilesystem(tickWrites: number) {
  let writes = 0;
  let content = "";
  return {
    filesystem: {
      writeFile: (_file: string, next: string) => {
        writes += 1;
        content = next;
        return Promise.resolve();
      },
      mtimeNs: () => Promise.resolve(BigInt(Math.floor(writes / tickWrites))),
      pause: () => Promise.resolve(),
    },
    writes: () => writes,
    content: () => content,
  };
}

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

test("keeps rewriting until a coarse-tick clock records a new mtime", async () => {
  const fake = coarseTickFilesystem(4);
  await fake.filesystem.writeFile("file", "original");
  // The measurement saw mtime 0 after one write; the next two writes land in
  // the same tick and would be invisible to a stat-based change check.
  await rewriteObservably("file", "replaced", { filesystem: fake.filesystem });
  expect(fake.writes()).toBe(4);
  expect(fake.content()).toBe("replaced");
});

test("fails loudly when the filesystem never records a new mtime", async () => {
  const fake = coarseTickFilesystem(Number.POSITIVE_INFINITY);
  await expect(
    rewriteObservably("file", "replaced", {
      filesystem: fake.filesystem,
      maxAttempts: 3,
    }),
  ).rejects.toThrow("mtime of file never advanced after 3 rewrites");
  expect(fake.writes()).toBe(3);
});

test("leaves a real file with the new bytes and a later mtime", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "media-rewrite-"));
  directories.push(directory);
  const file = path.join(directory, "video.mkv");
  await writeFile(file, "original bytes");
  const before = await lstat(file, { bigint: true });
  await rewriteObservably(file, "replaced bytes");
  const after = await lstat(file, { bigint: true });
  expect(after.mtimeNs).not.toBe(before.mtimeNs);
  expect(after.size).toBe(before.size);
  expect(after.ino).toBe(before.ino);
  expect(await readFile(file, "utf8")).toBe("replaced bytes");
});
