import { HYBRID_STANZA, stanzaTypes, type Resealer } from "./crypto.ts";
import type { ObjectStore } from "./object-store.ts";

/**
 * One-shot migration of the archive from X25519-only age files to the hybrid
 * post-quantum recipient. It walks every object in the bucket, skips those
 * that are already hybrid-only, and replaces the rest in place after the
 * resealer has proven the rewrite round-trips. It is idempotent: rerun it
 * after every machine runs a hybrid-aware toolkit to sweep up stragglers.
 */

export type ReencryptOptions = {
  readonly store: ObjectStore;
  /** Required unless `dryRun`; never called in a dry run. */
  readonly reseal: Resealer | null;
  /** Count recipient stanza types without writing anything. */
  readonly dryRun: boolean;
  /** Only keys under this prefix; empty means the whole bucket. */
  readonly prefix?: string;
  readonly concurrency?: number;
  readonly log?: (line: string) => void;
};

export type ReencryptReport = {
  readonly dryRun: boolean;
  readonly scanned: number;
  /** Objects that were already hybrid-only. */
  readonly alreadyHybrid: number;
  /** Objects rewritten (or, in a dry run, that would be). */
  readonly reencrypted: number;
  readonly bytesRewritten: number;
  /** Recipient stanza-type census of the objects as found. */
  readonly stanzaCensus: Readonly<Record<string, number>>;
  /** Objects that changed under us between the read and the write. */
  readonly changedConcurrently: readonly string[];
  readonly errors: readonly { key: string; message: string }[];
};

const DEFAULT_CONCURRENCY = 8;
const HEADER_BYTES = 8192;

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return Buffer.from(left).equals(Buffer.from(right));
}

type Totals = {
  scanned: number;
  alreadyHybrid: number;
  reencrypted: number;
  bytesRewritten: number;
  census: Record<string, number>;
  changed: string[];
  errors: { key: string; message: string }[];
};

async function migrateKey(
  options: ReencryptOptions,
  totals: Totals,
  key: string,
): Promise<void> {
  // The age header names every recipient, so the census and the
  // already-migrated skip need only the first few KiB, not the whole object.
  const head = await options.store.head(key, HEADER_BYTES);
  if (head === null) return;
  totals.scanned += 1;
  const types = stanzaTypes(head);
  const label = types.join("+");
  totals.census[label] = (totals.census[label] ?? 0) + 1;
  if (types.length > 0 && types.every((type) => type === HYBRID_STANZA)) {
    totals.alreadyHybrid += 1;
    return;
  }
  if (options.dryRun || options.reseal === null) {
    totals.reencrypted += 1;
    return;
  }
  const sealed = await options.store.get(key);
  if (sealed === null) return;
  const { sealed: rewritten } = await options.reseal(sealed);
  // Each machine owns its own prefix, so the only writer that can race is the
  // owner's push. Recheck right before the write rather than clobber it.
  const current = await options.store.get(key);
  if (current === null || !sameBytes(current, sealed)) {
    totals.changed.push(key);
    return;
  }
  await options.store.put(key, rewritten);
  const stored = await options.store.get(key);
  if (stored === null || !sameBytes(stored, rewritten)) {
    throw new Error("object read back differently after the write");
  }
  totals.reencrypted += 1;
  totals.bytesRewritten += rewritten.byteLength;
  if (totals.reencrypted % 100 === 0) {
    options.log?.(
      `reencrypt: ${String(totals.reencrypted)} objects rewritten so far`,
    );
  }
}

export async function reencryptArchive(
  options: ReencryptOptions,
): Promise<ReencryptReport> {
  if (!options.dryRun && options.reseal === null) {
    throw new Error("reencrypt needs a resealer unless it is a dry run");
  }
  const keys = await options.store.listKeys(options.prefix ?? "");
  const totals: Totals = {
    scanned: 0,
    alreadyHybrid: 0,
    reencrypted: 0,
    bytesRewritten: 0,
    census: {},
    changed: [],
    errors: [],
  };
  const queue = [...keys];
  const workers = Array.from(
    { length: Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY) },
    async () => {
      for (let key = queue.shift(); key !== undefined; key = queue.shift()) {
        try {
          await migrateKey(options, totals, key);
        } catch (error: unknown) {
          totals.errors.push({
            key,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
    },
  );
  await Promise.all(workers);
  return {
    dryRun: options.dryRun,
    scanned: totals.scanned,
    alreadyHybrid: totals.alreadyHybrid,
    reencrypted: totals.reencrypted,
    bytesRewritten: totals.bytesRewritten,
    stanzaCensus: totals.census,
    changedConcurrently: totals.changed.toSorted(),
    errors: totals.errors.toSorted((a, b) => a.key.localeCompare(b.key)),
  };
}
