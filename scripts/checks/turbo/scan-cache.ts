/**
 * Content-addressed cache of source scans for `check-unhashed-reads`, so the
 * verify-time fingerprint reads only files whose Git blob it has not seen.
 * One file per scanner version (its source, Bun and TypeScript), under the
 * verify step's trust-scoped formatter volume (`CI_FORMAT_CACHE_ROOT`) or the
 * checkout's `.turbo/`. Readers parse a snapshot; publication is atomic and
 * last-writer-wins, like the Prettier cache.
 */

import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import ts from "typescript";
import { z } from "zod";

import type { SourceScan } from "./source-graph.ts";

const Entries = z.record(
  z.string(),
  z.object({
    specifiers: z.array(z.string()),
    relativeReads: z.array(z.string()),
    named: z.array(z.string()),
  }),
);

/** Rescanning a few changed files is cheaper than rewriting the cache. */
const PUBLISH_AFTER_NEW_ENTRIES = 50;
const KEPT_VERSIONS = 3;

type ScanCache = {
  readonly get: (key: string) => SourceScan | undefined;
  readonly set: (key: string, scan: SourceScan) => void;
  /** Persist entries for `keys` (the current tree) once enough are new. */
  readonly publish: (keys: ReadonlySet<string>) => Promise<void>;
};

async function scannerVersion(): Promise<string> {
  const hash = new Bun.CryptoHasher("sha256");
  hash.update(`unhashed-reads-scan/v1\0${Bun.version}\0${ts.version}\0`);
  hash.update(
    await Bun.file(path.join(import.meta.dir, "source-graph.ts")).arrayBuffer(),
  );
  return hash.digest("hex");
}

async function readEntries(file: string): Promise<Map<string, SourceScan>> {
  const handle = Bun.file(file);
  const stored: unknown = (await handle.exists()) ? await handle.json() : {};
  return new Map(Object.entries(Entries.parse(stored)));
}

async function modifiedAt(file: string): Promise<number> {
  const info = await stat(file).catch(() => ({ mtimeMs: 0 }));
  return info.mtimeMs;
}

/** Keep the newest scanner versions; readers hold their own parsed copy. */
async function prune(directory: string, current: string): Promise<void> {
  const names = await readdir(directory);
  const files = names
    .filter((name) => /^[a-f\d]{64}\.json$/u.test(name))
    .map((name) => path.join(directory, name))
    .filter((file) => file !== current);
  const dated = await Promise.all(
    files.map(async (file) => ({ file, modified: await modifiedAt(file) })),
  );
  await Promise.all(
    dated
      .toSorted((left, right) => right.modified - left.modified)
      .slice(KEPT_VERSIONS - 1)
      .map((entry) => rm(entry.file, { force: true })),
  );
}

export async function openScanCache(
  repository: string,
  environment: Readonly<Record<string, string | undefined>>,
): Promise<ScanCache> {
  const shared = environment["CI_FORMAT_CACHE_ROOT"];
  const root =
    shared !== undefined && path.isAbsolute(shared)
      ? shared
      : path.join(repository, ".turbo");
  const directory = path.join(root, "unhashed-reads");
  const file = path.join(directory, `${await scannerVersion()}.json`);
  const entries = await readEntries(file);
  let added = 0;
  return {
    get: (key) => entries.get(key),
    set: (key, scan) => {
      entries.set(key, scan);
      added += 1;
    },
    publish: async (keys) => {
      if (added < PUBLISH_AFTER_NEW_ENTRIES) return;
      await mkdir(directory, { recursive: true });
      const kept = Object.fromEntries(
        [...entries].filter(([key]) => keys.has(key)),
      );
      const temporary = `${file}.tmp-${crypto.randomUUID()}`;
      try {
        await Bun.write(temporary, JSON.stringify(kept));
        await rename(temporary, file);
        await prune(directory, file);
      } finally {
        await rm(temporary, { force: true });
      }
    },
  };
}
