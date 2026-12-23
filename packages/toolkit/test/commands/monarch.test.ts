import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { zstdCompressSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { z } from "zod";
import {
  MONARCH_EXIT_CODES,
  monarchCatCommand,
  monarchDownloadCommand,
  monarchListCommand,
  monarchStatusCommand,
  type MonarchCommandDeps,
} from "#commands/monarch/monarch.ts";
import type { MonarchExportLatestManifest } from "@shepherdjerred/ops-model/monarch/export-manifest.ts";
import type { MonarchExportReader } from "#lib/monarch/exports.ts";
import {
  describeMonarchS3Error,
  sha256Hex,
  validateSnapshotId,
} from "#lib/monarch/manifest.ts";

let dir: string;
let out: string[];
let err: string[];
let rawChunks: Uint8Array[];

const TRANSACTIONS_CSV = "Date,Merchant,Amount\n2026-12-21,Coffee,-5.50\n";
const BALANCES_CSV = "Date,Balance,Account\n2026-12-21,1234.56,Checking\n";
const TRANSACTIONS_JSON = JSON.stringify([
  { Date: "2026-12-21", Merchant: "Coffee", Amount: "-5.50" },
]);
const BALANCES_JSON = JSON.stringify([
  { Date: "2026-12-21", Balance: "1234.56", Account: "Checking" },
]);
const ACCOUNTS_JSON = JSON.stringify([
  { id: "acc-1", displayName: "Checking" },
]);

function buildFixture(snapshotId = "2026-12-22"): {
  manifest: MonarchExportLatestManifest;
  objects: Map<string, Uint8Array>;
} {
  const txCsv = new TextEncoder().encode(TRANSACTIONS_CSV);
  const balCsv = new TextEncoder().encode(BALANCES_CSV);
  const txZst = new Uint8Array(
    zstdCompressSync(Buffer.from(TRANSACTIONS_JSON, "utf8")),
  );
  const balZst = new Uint8Array(
    zstdCompressSync(Buffer.from(BALANCES_JSON, "utf8")),
  );
  const accZst = new Uint8Array(
    zstdCompressSync(Buffer.from(ACCOUNTS_JSON, "utf8")),
  );
  const prefix = `snapshots/${snapshotId}/`;
  const manifest: MonarchExportLatestManifest = {
    schemaVersion: 1,
    snapshotId,
    manifestKey: `${prefix}manifest.json`,
    exportedAt: "2026-12-22T13:00:00.000Z",
    lastVerifiedAt: "2026-12-22T13:05:00.000Z",
    contentDigest: sha256Hex(new TextEncoder().encode("fixture-digest")),
    accountCount: 1,
    transactionCount: 1,
    balanceRowCount: 1,
    sessionExpiresAt: Math.floor(Date.parse("2027-02-20T00:00:00Z") / 1000),
    artifacts: {
      transactionsCsv: {
        key: `${prefix}transactions.csv`,
        sha256: sha256Hex(txCsv),
        bytes: txCsv.byteLength,
        contentType: "text/csv; charset=utf-8",
      },
      accountBalancesCsv: {
        key: `${prefix}account-balances.csv`,
        sha256: sha256Hex(balCsv),
        bytes: balCsv.byteLength,
        contentType: "text/csv; charset=utf-8",
      },
      transactionsJsonZst: {
        key: `${prefix}transactions.json.zst`,
        sha256: sha256Hex(txZst),
        bytes: txZst.byteLength,
        contentType: "application/zstd",
      },
      accountBalancesJsonZst: {
        key: `${prefix}account-balances.json.zst`,
        sha256: sha256Hex(balZst),
        bytes: balZst.byteLength,
        contentType: "application/zstd",
      },
      accountsJsonZst: {
        key: `${prefix}accounts.json.zst`,
        sha256: sha256Hex(accZst),
        bytes: accZst.byteLength,
        contentType: "application/zstd",
      },
    },
  };
  const objects = new Map<string, Uint8Array>([
    ["latest.json", new TextEncoder().encode(JSON.stringify(manifest))],
    [
      `${prefix}manifest.json`,
      new TextEncoder().encode(JSON.stringify(manifest)),
    ],
    [`${prefix}transactions.csv`, txCsv],
    [`${prefix}account-balances.csv`, balCsv],
    [`${prefix}transactions.json.zst`, txZst],
    [`${prefix}account-balances.json.zst`, balZst],
    [`${prefix}accounts.json.zst`, accZst],
  ]);
  return { manifest, objects };
}

function memoryReader(
  objects: Map<string, Uint8Array>,
  snapshots: string[] = ["2026-12-22", "2026-12-21"],
  reads?: string[],
): MonarchExportReader {
  return {
    readObject: (key) => {
      reads?.push(key);
      return Promise.resolve(objects.get(key));
    },
    listSnapshotIds: () => Promise.resolve(snapshots),
  };
}

function makeDeps(reader: MonarchExportReader): MonarchCommandDeps {
  return {
    createReader: () => Promise.resolve(reader),
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    writeRaw: (bytes) => rawChunks.push(bytes),
    now: () => new Date("2026-12-22T14:00:00Z"),
  };
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "monarch-cli-test-"));
  out = [];
  err = [];
  rawChunks = [];
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("toolkit monarch", () => {
  test("status prints summary and --json prints validated manifest", async () => {
    const { manifest, objects } = buildFixture();
    const reader = memoryReader(objects);

    expect(await monarchStatusCommand({}, makeDeps(reader))).toBe(
      MONARCH_EXIT_CODES.ok,
    );
    expect(out.join("\n")).toContain("Snapshot:      2026-12-22");
    expect(out.join("\n")).toContain(
      "1 transactions, 1 balance rows, 1 accounts",
    );
    expect(out.join("\n")).toContain("transactions.csv");

    out = [];
    expect(await monarchStatusCommand({ json: true }, makeDeps(reader))).toBe(
      MONARCH_EXIT_CODES.ok,
    );
    expect(JSON.parse(out.join("\n"))).toEqual(manifest);
  });

  test("ls lists snapshot ids in text and json", async () => {
    const { objects } = buildFixture();
    const reader = memoryReader(objects, ["2026-12-22", "2026-12-21"]);

    expect(await monarchListCommand({}, makeDeps(reader))).toBe(
      MONARCH_EXIT_CODES.ok,
    );
    expect(out).toEqual(["2026-12-22", "2026-12-21"]);

    out = [];
    expect(await monarchListCommand({ json: true }, makeDeps(reader))).toBe(
      MONARCH_EXIT_CODES.ok,
    );
    expect(JSON.parse(out.join("\n"))).toEqual({
      snapshots: ["2026-12-22", "2026-12-21"],
    });
  });

  test("download writes verified CSVs, skips cached matches, and supports --force", async () => {
    const { objects } = buildFixture();
    const reads: string[] = [];
    const reader = memoryReader(objects, ["2026-12-22"], reads);
    const outDir = path.join(dir, "export");

    expect(
      await monarchDownloadCommand(
        { out: outDir, json: true },
        makeDeps(reader),
      ),
    ).toBe(MONARCH_EXIT_CODES.ok);

    const DownloadJsonSchema = z.object({
      snapshotId: z.string(),
      files: z.array(z.object({ path: z.string(), skipped: z.boolean() })),
    });
    const first = DownloadJsonSchema.parse(JSON.parse(out.join("\n")));
    expect(first.snapshotId).toBe("2026-12-22");
    expect(first.files).toHaveLength(2);
    expect(first.files.every((file) => !file.skipped)).toBe(true);
    expect(await readFile(path.join(outDir, "transactions.csv"), "utf8")).toBe(
      TRANSACTIONS_CSV,
    );
    expect(
      await readFile(path.join(outDir, "account-balances.csv"), "utf8"),
    ).toBe(BALANCES_CSV);

    // Second run without --force skips both already-verified CSV downloads.
    reads.length = 0;
    out = [];
    expect(
      await monarchDownloadCommand(
        { out: outDir, json: true },
        makeDeps(reader),
      ),
    ).toBe(MONARCH_EXIT_CODES.ok);
    const second = DownloadJsonSchema.parse(JSON.parse(out.join("\n")));
    expect(second.files.every((file) => file.skipped)).toBe(true);
    expect(reads).toEqual(["latest.json"]);

    // Third run with --force re-downloads even when cached files match.
    reads.length = 0;
    out = [];
    expect(
      await monarchDownloadCommand(
        { out: outDir, force: true, json: true },
        makeDeps(reader),
      ),
    ).toBe(MONARCH_EXIT_CODES.ok);
    const third = DownloadJsonSchema.parse(JSON.parse(out.join("\n")));
    expect(third.files.every((file) => !file.skipped)).toBe(true);
    expect(reads).toContain("snapshots/2026-12-22/transactions.csv");
  });

  test("download --format json --decompress expands .json.zst to .json", async () => {
    const { objects } = buildFixture();
    const reader = memoryReader(objects);
    const outDir = path.join(dir, "json-export");

    expect(
      await monarchDownloadCommand(
        { out: outDir, format: "json", decompress: true, json: true },
        makeDeps(reader),
      ),
    ).toBe(MONARCH_EXIT_CODES.ok);

    expect(await readFile(path.join(outDir, "transactions.json"), "utf8")).toBe(
      TRANSACTIONS_JSON,
    );
    expect(
      await readFile(path.join(outDir, "account-balances.json"), "utf8"),
    ).toBe(BALANCES_JSON);
    expect(await readFile(path.join(outDir, "accounts.json"), "utf8")).toBe(
      ACCOUNTS_JSON,
    );
  });

  test("download rejects corrupted bytes on SHA-256 mismatch and leaves target untouched", async () => {
    const { objects } = buildFixture();
    objects.set(
      "snapshots/2026-12-22/transactions.csv",
      new TextEncoder().encode("tampered"),
    );
    const reader = memoryReader(objects);
    const outDir = path.join(dir, "corrupt");

    expect(
      await monarchDownloadCommand({ out: outDir }, makeDeps(reader)),
    ).toBe(MONARCH_EXIT_CODES.error);
    expect(err.join("\n")).toContain("SHA-256 mismatch");
    expect(await Bun.file(path.join(outDir, "transactions.csv")).exists()).toBe(
      false,
    );
  });

  test("cat streams verified transactions, balances, and manifest, and rejects bad target", async () => {
    const { objects } = buildFixture();
    const reader = memoryReader(objects);

    expect(await monarchCatCommand("transactions", {}, makeDeps(reader))).toBe(
      MONARCH_EXIT_CODES.ok,
    );
    expect(new TextDecoder().decode(Buffer.concat(rawChunks))).toBe(
      TRANSACTIONS_CSV,
    );

    rawChunks = [];
    expect(
      await monarchCatCommand(
        "balances",
        { snapshot: "2026-12-22" },
        makeDeps(reader),
      ),
    ).toBe(MONARCH_EXIT_CODES.ok);
    expect(new TextDecoder().decode(Buffer.concat(rawChunks))).toBe(
      BALANCES_CSV,
    );

    expect(await monarchCatCommand("bogus", {}, makeDeps(reader))).toBe(
      MONARCH_EXIT_CODES.error,
    );
    expect(err.join("\n")).toContain("target must be");
  });

  test("rejects path traversal snapshot ids and redacts secrets in error messages", async () => {
    expect(() => validateSnapshotId("../evil")).toThrow("Invalid snapshot id");
    expect(() => validateSnapshotId("2026/12/22")).toThrow(
      "Invalid snapshot id",
    );

    const fakeKey = ["AKIA", "ABCDEFGHIJKLMNOP"].join("");
    const fakeSig = "a".repeat(20);
    const scrubbed = describeMonarchS3Error(
      new Error(`failed with AccessKeyId=${fakeKey} Signature=${fakeSig}`),
      "monarch-exports",
    );
    expect(scrubbed).not.toContain(fakeKey);
    expect(scrubbed).not.toContain(fakeSig);
    expect(scrubbed).toContain("[redacted]");

    // Overwriting a stale local file replaces it cleanly when checksum differs.
    const { objects } = buildFixture();
    const outDir = path.join(dir, "stale");
    await Bun.write(path.join(outDir, "transactions.csv"), "stale-data");
    expect(
      await monarchDownloadCommand(
        { out: outDir },
        makeDeps(memoryReader(objects)),
      ),
    ).toBe(MONARCH_EXIT_CODES.ok);
    expect(await readFile(path.join(outDir, "transactions.csv"), "utf8")).toBe(
      TRANSACTIONS_CSV,
    );
  });
});
