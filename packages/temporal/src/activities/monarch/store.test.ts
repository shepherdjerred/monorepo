import { zstdDecompressSync } from "node:zlib";
import {
  LATEST_MANIFEST_KEY,
  type MonarchExportLatestManifest,
} from "@shepherdjerred/ops-model/monarch/export-manifest.ts";
import { describe, expect, test } from "vitest";
import type { MonarchExportPayload } from "./client.ts";
import {
  persistMonarchExport,
  type MonarchExportObjectStore,
} from "./store.ts";

function createMemoryStore(): {
  readonly store: MonarchExportObjectStore;
  readonly objects: Map<string, { bytes: Uint8Array; contentType: string }>;
  readonly writeOrder: string[];
  getLatest: () => MonarchExportLatestManifest | undefined;
} {
  const objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const writeOrder: string[] = [];
  let latest: MonarchExportLatestManifest | undefined;

  const store: MonarchExportObjectStore = {
    async readLatest() {
      return latest;
    },
    async writeLatest(manifest) {
      latest = manifest;
      writeOrder.push(LATEST_MANIFEST_KEY);
    },
    async putBytes(key, body, contentType) {
      objects.set(key, { bytes: new Uint8Array(body), contentType });
      writeOrder.push(key);
    },
  };

  return {
    store,
    objects,
    writeOrder,
    getLatest: () => latest,
  };
}

const SAMPLE_PAYLOAD: MonarchExportPayload = {
  accounts: [
    {
      id: "acc-1",
      displayName: "Checking",
      currentBalance: 1200,
      displayBalance: 1200,
      isHidden: false,
      isAsset: true,
      includeInNetWorth: true,
    },
  ],
  transactionsCsv:
    "Date,Merchant,Category,Account,Amount\n2026-12-22,Coffee,Coffee Shops,Checking,-5.50\n",
  accountBalancesCsv: "Date,Balance,Account\n2026-12-22,1200.00,Checking\n",
  transactionsRows: [
    {
      Date: "2026-12-22",
      Merchant: "Coffee",
      Category: "Coffee Shops",
      Account: "Checking",
      Amount: "-5.50",
    },
  ],
  accountBalancesRows: [
    { Date: "2026-12-22", Balance: "1200.00", Account: "Checking" },
  ],
  sessionExpiresAt: 1_803_163_602,
};

describe("persistMonarchExport", () => {
  test("uploads all CSV + zstd JSON artifacts and manifest.json before advancing latest.json", async () => {
    const memory = createMemoryStore();
    const result = await persistMonarchExport({
      store: memory.store,
      payload: SAMPLE_PAYLOAD,
      exportedAt: "2026-12-22T13:00:00.000Z",
    });

    expect(result.status).toBe("snapshotted");
    expect(result.snapshotId).toBe("2026-12-22");
    expect(result.totalUploadedBytes).toBeGreaterThan(0);
    expect(memory.writeOrder.at(-1)).toBe(LATEST_MANIFEST_KEY);
    expect(memory.writeOrder.at(-2)).toBe("snapshots/2026-12-22/manifest.json");

    const txZst = memory.objects.get(
      "snapshots/2026-12-22/transactions.json.zst",
    );
    expect(txZst?.contentType).toBe("application/zstd");
    const decodedTx: unknown = JSON.parse(
      zstdDecompressSync(txZst!.bytes).toString("utf8"),
    );
    expect(decodedTx).toEqual(SAMPLE_PAYLOAD.transactionsRows);

    const accountsZst = memory.objects.get(
      "snapshots/2026-12-22/accounts.json.zst",
    );
    expect(
      JSON.parse(zstdDecompressSync(accountsZst!.bytes).toString("utf8")),
    ).toEqual(SAMPLE_PAYLOAD.accounts);
  });

  test("skips uploading duplicate snapshot bytes when content digest is unchanged", async () => {
    const memory = createMemoryStore();
    await persistMonarchExport({
      store: memory.store,
      payload: SAMPLE_PAYLOAD,
      exportedAt: "2026-12-22T13:00:00.000Z",
    });
    const objectCountAfterFirst = memory.objects.size;

    const second = await persistMonarchExport({
      store: memory.store,
      payload: SAMPLE_PAYLOAD,
      exportedAt: "2026-12-23T13:00:00.000Z",
    });

    expect(second.status).toBe("unchanged");
    expect(second.snapshotId).toBe("2026-12-22");
    expect(second.totalUploadedBytes).toBe(0);
    expect(memory.objects.size).toBe(objectCountAfterFirst);
    expect(memory.getLatest()?.lastVerifiedAt).toBe("2026-12-23T13:00:00.000Z");
    expect(memory.getLatest()?.exportedAt).toBe("2026-12-22T13:00:00.000Z");
  });

  test("uses a timestamp suffix when a second distinct snapshot lands on the same UTC date", async () => {
    const memory = createMemoryStore();
    await persistMonarchExport({
      store: memory.store,
      payload: SAMPLE_PAYLOAD,
      exportedAt: "2026-12-22T13:00:00.000Z",
    });

    const modified: MonarchExportPayload = {
      ...SAMPLE_PAYLOAD,
      transactionsCsv: `${SAMPLE_PAYLOAD.transactionsCsv}2026-12-22,Tea,Coffee Shops,Checking,-4.00\n`,
      transactionsRows: [
        ...SAMPLE_PAYLOAD.transactionsRows,
        {
          Date: "2026-12-22",
          Merchant: "Tea",
          Category: "Coffee Shops",
          Account: "Checking",
          Amount: "-4.00",
        },
      ],
    };
    const second = await persistMonarchExport({
      store: memory.store,
      payload: modified,
      exportedAt: "2026-12-22T18:15:30.000Z",
    });

    expect(second.status).toBe("snapshotted");
    expect(second.snapshotId).toBe("2026-12-22-181530Z");
    expect(memory.objects.has("snapshots/2026-12-22/manifest.json")).toBe(true);
    expect(
      memory.objects.has("snapshots/2026-12-22-181530Z/manifest.json"),
    ).toBe(true);
  });
});
