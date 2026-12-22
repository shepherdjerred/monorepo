/**
 * Shared streaming helpers for SQLite -> PostgreSQL cutover migrations and
 * constant-memory parity verification.
 */
import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";

/** Defaults keep large SQLite snapshot reads within tight container memory limits. */
export const DEFAULT_SQLITE_CACHE_SIZE_KB = 16_000;
export const DEFAULT_SQLITE_MMAP_SIZE_BYTES = 0;

export type BoundedSqlitePragmaOptions = {
  /** Maximum SQLite page cache in KiB (applied as negative `PRAGMA cache_size`). */
  readonly cacheSizeKb?: number;
  /** Maximum memory-mapped I/O size in bytes (`0` disables mmap to keep RSS bounded). */
  readonly mmapSizeBytes?: number;
  /** Enables `PRAGMA foreign_keys = ON` when `true`. */
  readonly foreignKeys?: boolean;
};

/**
 * Applies bounded memory pragmas to a SQLite connection before scanning or
 * snapshotting large tables so container RSS stays predictable.
 */
export function applyBoundedSqlitePragmas(
  db: Database,
  options: BoundedSqlitePragmaOptions = {},
): void {
  const cacheSizeKb = options.cacheSizeKb ?? DEFAULT_SQLITE_CACHE_SIZE_KB;
  const mmapSizeBytes = options.mmapSizeBytes ?? DEFAULT_SQLITE_MMAP_SIZE_BYTES;
  if (!Number.isSafeInteger(cacheSizeKb) || cacheSizeKb <= 0) {
    throw new RangeError(
      `cacheSizeKb must be a positive safe integer, got ${String(cacheSizeKb)}`,
    );
  }
  if (!Number.isSafeInteger(mmapSizeBytes) || mmapSizeBytes < 0) {
    throw new RangeError(
      `mmapSizeBytes must be a non-negative safe integer, got ${String(mmapSizeBytes)}`,
    );
  }
  db.run(`PRAGMA cache_size = -${String(cacheSizeKb)};`);
  db.run(`PRAGMA mmap_size = ${String(mmapSizeBytes)};`);
  if (options.foreignKeys === true) {
    db.run("PRAGMA foreign_keys = ON;");
  }
}

export type KeysetBatchOptions<TRow, TCursor> = {
  readonly batchSize: number;
  readonly fetchPage: (
    cursor: TCursor | undefined,
    limit: number,
  ) => readonly TRow[] | Promise<readonly TRow[]>;
  readonly getCursor: (row: TRow) => TCursor;
  readonly onBatch: (
    batch: readonly TRow[],
    batchIndex: number,
  ) => void | Promise<void>;
};

/**
 * Streams rows across keyset-paginated batches in constant memory, guarding
 * against stalled cursors so an infinite pagination loop fails loudly.
 */
export async function forEachKeysetBatch<TRow, TCursor>(
  options: KeysetBatchOptions<TRow, TCursor>,
): Promise<number> {
  if (!Number.isSafeInteger(options.batchSize) || options.batchSize <= 0) {
    throw new RangeError(
      `batchSize must be a positive safe integer, got ${String(options.batchSize)}`,
    );
  }
  let cursor: TCursor | undefined;
  let totalRows = 0;
  let batchIndex = 0;

  for (;;) {
    const batch = await options.fetchPage(cursor, options.batchSize);
    const last = batch.at(-1);
    if (last === undefined) {
      return totalRows;
    }
    await options.onBatch(batch, batchIndex);
    totalRows += batch.length;
    batchIndex += 1;

    const nextCursor = options.getCursor(last);
    if (cursor !== undefined && Object.is(nextCursor, cursor)) {
      throw new Error(
        `Keyset pagination cursor did not advance past ${String(cursor)}`,
      );
    }
    cursor = nextCursor;
  }
}

export type UnseenPrismaRowsOptions<TId, TRow> = {
  readonly idScanBatchSize: number;
  readonly rowFetchBatchSize: number;
  readonly seenIds: ReadonlySet<TId>;
  readonly findIdPage: (args: {
    readonly where?: { readonly id: { readonly gt: TId } };
    readonly select: { readonly id: true };
    readonly orderBy: { readonly id: "asc" };
    readonly take: number;
  }) => Promise<readonly { readonly id: TId }[]>;
  readonly findRowsByIds: (args: {
    readonly where: { readonly id: { readonly in: TId[] } };
    readonly orderBy: { readonly id: "asc" };
    readonly take: number;
  }) => Promise<readonly TRow[]>;
  readonly onRow: (row: TRow) => void;
};

/**
 * Streams target-table IDs via keyset pagination, filters out IDs already seen
 * in the source snapshot, and fetches full rows for unseen extras in bounded
 * chunks so discrepancy reporting never loads an entire table into memory.
 */
export async function forEachUnseenPrismaRows<TId, TRow>(
  options: UnseenPrismaRowsOptions<TId, TRow>,
): Promise<number> {
  if (
    !Number.isSafeInteger(options.rowFetchBatchSize) ||
    options.rowFetchBatchSize <= 0
  ) {
    throw new RangeError(
      `rowFetchBatchSize must be a positive safe integer, got ${String(options.rowFetchBatchSize)}`,
    );
  }
  let extraCount = 0;
  await forEachKeysetBatch({
    batchSize: options.idScanBatchSize,
    fetchPage: async (cursor: TId | undefined, limit) => {
      const page = await options.findIdPage({
        ...(cursor === undefined ? {} : { where: { id: { gt: cursor } } }),
        select: { id: true },
        orderBy: { id: "asc" },
        take: limit,
      });
      return page.map((row) => row.id);
    },
    getCursor: (id) => id,
    onBatch: async (idPage) => {
      const extraIds = idPage.filter((id) => !options.seenIds.has(id));
      for (let i = 0; i < extraIds.length; i += options.rowFetchBatchSize) {
        const slice = extraIds.slice(i, i + options.rowFetchBatchSize);
        const rows = await options.findRowsByIds({
          where: { id: { in: slice } },
          orderBy: { id: "asc" },
          take: slice.length,
        });
        for (const row of rows) {
          options.onRow(row);
        }
        extraCount += rows.length;
      }
    },
  });
  return extraCount;
}

export type StreamingTableHasher = {
  /** Feeds one canonical JSON-serializable row into the streaming SHA-256 digest. */
  readonly feedJson: (record: unknown) => void;
  /** Feeds one keyed binary payload into the streaming SHA-256 digest. */
  readonly feedBytes: (key: string, bytes: Uint8Array) => void;
  /** Number of entries fed so far. */
  readonly count: () => number;
  /** Cumulative byte length of payloads passed to `feedBytes`. */
  readonly totalBytes: () => number;
  /** Finalizes and returns the hex-encoded SHA-256 digest (idempotent). */
  readonly digestHex: () => string;
};

/**
 * Incrementally hashes canonicalized table rows or binary payloads with SHA-256
 * so full-table parity checks stay in constant heap.
 */
export function createStreamingTableHasher(): StreamingTableHasher {
  const hash = createHash("sha256");
  let rowCount = 0;
  let byteCount = 0;
  let finalizedDigest: string | undefined;

  const assertMutable = (): void => {
    if (finalizedDigest !== undefined) {
      throw new Error(
        "StreamingTableHasher cannot accept new records after digestHex() has been called",
      );
    }
  };

  return {
    feedJson(record: unknown): void {
      assertMutable();
      hash.update(JSON.stringify(record));
      hash.update("\n");
      rowCount += 1;
    },
    feedBytes(key: string, bytes: Uint8Array): void {
      assertMutable();
      hash.update(key);
      hash.update(":");
      hash.update(bytes);
      hash.update("\n");
      rowCount += 1;
      byteCount += bytes.byteLength;
    },
    count(): number {
      return rowCount;
    },
    totalBytes(): number {
      return byteCount;
    },
    digestHex(): string {
      finalizedDigest ??= hash.digest("hex");
      return finalizedDigest;
    },
  };
}
