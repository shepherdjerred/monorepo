/**
 * Tier 2 historical merchant/item memory index built from previously approved
 * transactions. Pure TypeScript — zero DB or HTTP dependencies.
 */

import type { HistoricalTransactionRecord, ReceiptLineItem } from "./types.ts";

type MemoryEntry = {
  readonly category: string;
  readonly categoryId?: string;
  count: number;
};

type MemoryBucket = {
  readonly counts: Map<string, MemoryEntry>;
  total: number;
};

export type HistoricalMemoryMatch = {
  readonly category: string;
  readonly categoryId?: string;
  readonly confidence: number;
  readonly sampleCount: number;
  readonly source: "merchant" | "item";
};

export type HistoricalMemoryOptions = {
  readonly minSamples?: number;
  readonly minConsistency?: number;
};

function normalizeKey(raw: string): string {
  return raw
    .toLowerCase()
    .replaceAll(/[^a-z0-9\s]/g, " ")
    .replaceAll(/\s+/g, " ")
    .trim();
}

export class HistoricalMemoryIndex {
  private readonly byMerchant = new Map<string, MemoryBucket>();
  private readonly byItem = new Map<string, MemoryBucket>();
  private readonly minSamples: number;
  private readonly minConsistency: number;

  constructor(
    records: readonly HistoricalTransactionRecord[],
    options?: HistoricalMemoryOptions,
  ) {
    this.minSamples = options?.minSamples ?? 2;
    this.minConsistency = options?.minConsistency ?? 0.8;

    for (const record of records) {
      if (!record.approved) {
        continue;
      }
      const merchantKey = normalizeKey(record.merchant);
      if (merchantKey.length > 0) {
        this.recordVote(
          this.byMerchant,
          merchantKey,
          record.category,
          record.categoryId,
        );
      }
      for (const title of record.itemTitles ?? []) {
        const itemKey = normalizeKey(title);
        if (itemKey.length > 0) {
          this.recordVote(
            this.byItem,
            itemKey,
            record.category,
            record.categoryId,
          );
        }
      }
    }
  }

  private recordVote(
    index: Map<string, MemoryBucket>,
    key: string,
    category: string,
    categoryId: string | undefined,
  ): void {
    let bucket = index.get(key);
    if (bucket === undefined) {
      bucket = { counts: new Map(), total: 0 };
      index.set(key, bucket);
    }
    bucket.total += 1;
    const catKey = category.toLowerCase();
    const existing = bucket.counts.get(catKey);
    if (existing === undefined) {
      bucket.counts.set(catKey, {
        category,
        ...(categoryId === undefined ? {} : { categoryId }),
        count: 1,
      });
    } else {
      existing.count += 1;
    }
  }

  private resolveBucket(
    bucket: MemoryBucket | undefined,
    source: "merchant" | "item",
  ): HistoricalMemoryMatch | null {
    if (bucket === undefined || bucket.total < this.minSamples) {
      return null;
    }
    let best: MemoryEntry | undefined;
    for (const entry of bucket.counts.values()) {
      if (
        best === undefined ||
        entry.count > best.count ||
        (entry.count === best.count &&
          entry.category.localeCompare(best.category) < 0)
      ) {
        best = entry;
      }
    }
    if (best === undefined) {
      return null;
    }
    const consistency = best.count / bucket.total;
    if (consistency < this.minConsistency) {
      return null;
    }
    const sampleBonus = Math.min(0.06, (best.count - this.minSamples) * 0.015);
    const confidence = Math.min(
      0.98,
      Number((consistency * 0.92 + sampleBonus).toFixed(4)),
    );
    return {
      category: best.category,
      ...(best.categoryId === undefined ? {} : { categoryId: best.categoryId }),
      confidence,
      sampleCount: best.count,
      source,
    };
  }

  lookupMerchant(merchant: string): HistoricalMemoryMatch | null {
    return this.resolveBucket(
      this.byMerchant.get(normalizeKey(merchant)),
      "merchant",
    );
  }

  lookupItem(itemTitle: string): HistoricalMemoryMatch | null {
    return this.resolveBucket(this.byItem.get(normalizeKey(itemTitle)), "item");
  }

  lookup(
    merchant: string,
    receiptItems?: readonly ReceiptLineItem[],
  ): HistoricalMemoryMatch | null {
    const merchantMatch = this.lookupMerchant(merchant);
    if (merchantMatch !== null) {
      return merchantMatch;
    }
    const singleItem = receiptItems?.length === 1 ? receiptItems[0] : undefined;
    return singleItem === undefined ? null : this.lookupItem(singleItem.title);
  }
}
