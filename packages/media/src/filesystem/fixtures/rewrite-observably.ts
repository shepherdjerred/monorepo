import { lstat, writeFile } from "node:fs/promises";

type RewriteFilesystem = {
  readonly writeFile: (file: string, content: string) => Promise<void>;
  readonly mtimeNs: (file: string) => Promise<bigint>;
  readonly pause: () => Promise<void>;
};

const nodeFilesystem: RewriteFilesystem = {
  writeFile: (file, content) => writeFile(file, content),
  mtimeNs: async (file) => {
    const stats = await lstat(file, { bigint: true });
    return stats.mtimeNs;
  },
  pause: () =>
    new Promise((resolve) => {
      setTimeout(resolve, 1);
    }),
};

/**
 * Rewrites `file` until the filesystem records a new mtime. Filesystems that
 * stamp from a coarse clock tick (ZFS, HFS+) give two writes in one tick the
 * same timestamp, so a same-size rewrite right after a measurement is
 * indistinguishable from no rewrite. Drift tests use this to exercise the
 * observable-rewrite case on every filesystem.
 */
export async function rewriteObservably(
  file: string,
  content: string,
  options: { maxAttempts?: number; filesystem?: RewriteFilesystem } = {},
): Promise<void> {
  const filesystem = options.filesystem ?? nodeFilesystem;
  const maxAttempts = options.maxAttempts ?? 5000;
  const before = await filesystem.mtimeNs(file);
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    await filesystem.writeFile(file, content);
    if ((await filesystem.mtimeNs(file)) !== before) return;
    await filesystem.pause();
  }
  throw new Error(
    `mtime of ${file} never advanced after ${String(maxAttempts)} rewrites`,
  );
}
