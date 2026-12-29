import { mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import {
  ArtworkFileSchema,
  ArtworkSizeSchema,
  artworkContentType,
  hasArtworkSignature,
  type ArtworkSize,
} from "#shared/artwork/proxy.ts";
import type { ArtworkTelemetry } from "./telemetry.ts";

/** Never matches `ArtworkFileSchema`, so a reader cannot be handed one. */
const TEMPORARY_PREFIX = ".writing-";
const SCAN_STAT_CONCURRENCY = 32;

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function runBounded<T>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      for (;;) {
        const index = cursor;
        cursor += 1;
        const item = items[index];
        if (item === undefined) return;
        await work(item);
      }
    },
  );
  await Promise.all(workers);
}

/**
 * Artwork bytes in one directory, laid out as `<root>/<size>/<file>`.
 *
 * An entry is keyed by size and file name and never expires. TMDB's CDN may
 * re-encode a file, so two fetches of one name can differ in bytes, but they
 * are the same picture: a stored copy stays a valid image for its name. The
 * only removal is least-recently-used eviction once the stored bytes pass the
 * cap.
 * The index (key to byte length, oldest use first) lives in memory and is
 * built eagerly when the cache opens, ordered by modification time because
 * recency is not written to disk: a hit only reorders the index. Nothing here
 * runs on a timer.
 */
export class ArtworkDiskCache {
  private index: Promise<Map<string, number>> | null = null;
  private entries: Map<string, number> | null = null;
  private bytes = 0;

  private constructor(
    private readonly root: string,
    private readonly maximumBytes: number,
    private readonly telemetry: ArtworkTelemetry,
  ) {}

  /**
   * Creates `root` when it is absent, proves it is writable, and eagerly scans
   * existing entries so the first artwork request never blocks on a cold scan.
   * A root that cannot be created or written stops the server: the cache is
   * never switched off or moved somewhere else.
   */
  static async open(
    root: string,
    maximumBytes: number,
    telemetry: ArtworkTelemetry,
  ): Promise<ArtworkDiskCache> {
    const probe = path.join(root, `${TEMPORARY_PREFIX}${crypto.randomUUID()}`);
    try {
      await mkdir(root, { recursive: true });
      const handle = await open(probe, "wx");
      await handle.close();
      await rm(probe);
    } catch (error) {
      throw new Error(
        `Artwork cache directory ${root} cannot be created or is not writable`,
        { cause: error },
      );
    }
    const cache = new ArtworkDiskCache(root, maximumBytes, telemetry);
    await cache.load();
    return cache;
  }

  /** Entry count and stored bytes, or `null` before the first scan. */
  stored(): { entries: number; bytes: number } | null {
    return this.entries === null
      ? null
      : { entries: this.entries.size, bytes: this.bytes };
  }

  /**
   * The cached bytes, or `null` when the caller has to fetch. An entry whose
   * file is gone, empty, or does not start with its type's signature is
   * reported, removed and treated as absent; it is never served.
   */
  async read(
    size: ArtworkSize,
    file: string,
  ): Promise<Uint8Array<ArrayBuffer> | null> {
    const key = `${size}/${file}`;
    const entries = await this.load();
    if (!entries.has(key)) return null;
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = await Bun.file(this.location(size, file)).bytes();
    } catch (error) {
      if (!isMissing(error)) throw error;
      this.forget(entries, key);
      this.telemetry.corrupt(key, "missing");
      return null;
    }
    if (!hasArtworkSignature(artworkContentType(file), bytes)) {
      this.forget(entries, key);
      await rm(this.location(size, file), { force: true });
      this.telemetry.corrupt(
        key,
        bytes.byteLength === 0 ? "empty" : "signature",
      );
      return null;
    }
    // An eviction during the read has already dropped the entry; leave it out.
    const length = entries.get(key);
    if (length !== undefined) {
      entries.delete(key);
      entries.set(key, length);
    }
    return bytes;
  }

  /**
   * Stores validated bytes, then evicts down to the cap. The bytes are written
   * to a temporary file in the same directory and atomically renamed into
   * place, without per-file fsync since cached artwork is disposable and
   * re-validated by magic bytes on read.
   */
  async write(size: ArtworkSize, file: string, bytes: Uint8Array) {
    const key = `${size}/${file}`;
    const entries = await this.load();
    const target = this.location(size, file);
    const temporary = path.join(
      path.dirname(target),
      `${TEMPORARY_PREFIX}${file}.${crypto.randomUUID()}`,
    );
    await mkdir(path.dirname(target), { recursive: true });
    try {
      const handle = await open(temporary, "wx");
      try {
        await handle.writeFile(bytes);
      } finally {
        await handle.close();
      }
      await rename(temporary, target);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
    this.forget(entries, key);
    entries.set(key, bytes.byteLength);
    this.bytes += bytes.byteLength;
    await this.evict(entries, key);
  }

  private location(size: ArtworkSize, file: string): string {
    return path.join(this.root, size, ArtworkFileSchema.parse(file));
  }

  private forget(entries: Map<string, number>, key: string): void {
    this.bytes -= entries.get(key) ?? 0;
    entries.delete(key);
  }

  /** Picks victims synchronously so concurrent writes never count one twice. */
  private async evict(entries: Map<string, number>, keep: string) {
    const victims: string[] = [];
    let freed = 0;
    for (const [key, length] of entries) {
      if (this.bytes <= this.maximumBytes) break;
      if (key === keep) continue;
      this.forget(entries, key);
      victims.push(key);
      freed += length;
    }
    if (victims.length === 0) return;
    await Promise.all(
      victims.map((key) => rm(path.join(this.root, key), { force: true })),
    );
    this.telemetry.evicted(victims.length, freed);
  }

  private load(): Promise<Map<string, number>> {
    this.index ??= this.scan();
    return this.index;
  }

  private async scan(): Promise<Map<string, number>> {
    try {
      const listings = await Promise.all(
        ArtworkSizeSchema.options.map(async (size) => ({
          size,
          names: await this.list(size),
        })),
      );
      const abandoned: string[] = [];
      const candidates: { key: string; target: string }[] = [];
      for (const { size, names } of listings) {
        for (const name of names) {
          const target = path.join(this.root, size, name);
          if (name.startsWith(TEMPORARY_PREFIX)) abandoned.push(target);
          else if (ArtworkFileSchema.safeParse(name).success)
            candidates.push({ key: `${size}/${name}`, target });
        }
      }
      const found: { key: string; length: number; modified: number }[] = [];
      await Promise.all([
        runBounded(abandoned, SCAN_STAT_CONCURRENCY, (target) =>
          rm(target, { force: true }),
        ),
        runBounded(
          candidates,
          SCAN_STAT_CONCURRENCY,
          async ({ key, target }) => {
            try {
              const { size: length, mtimeMs } = await stat(target);
              found.push({ key, length, modified: mtimeMs });
            } catch (error) {
              if (!isMissing(error)) throw error;
            }
          },
        ),
      ]);
      found.sort((left, right) => left.modified - right.modified);
      const entries = new Map(found.map(({ key, length }) => [key, length]));
      this.bytes = found.reduce((total, { length }) => total + length, 0);
      this.entries = entries;
      return entries;
    } catch (error) {
      this.index = null;
      throw error;
    }
  }

  private async list(size: ArtworkSize): Promise<string[]> {
    try {
      return await readdir(path.join(this.root, size));
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
  }
}
