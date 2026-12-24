import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { zstdDecompressSync } from "node:zlib";
import {
  Decrypter,
  generateHybridIdentity,
  generateX25519Identity,
  identityToRecipient,
} from "age-encryption";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  etcdSnapshotLastSuccessTimestampSeconds,
  etcdSnapshotStoredBytes,
} from "#observability/metrics-ops-schedules.ts";
import { captureSnapshot, pruneSnapshots } from "./activity.ts";
import { parseSnapshotInfo, verifySnapshotDigest } from "./capture.ts";
import {
  expiredSnapshots,
  MAXIMUM_DELETED_PER_RUN,
  MINIMUM_KEPT,
  snapshotKey,
} from "./retention.ts";
import type { SnapshotStore } from "./store.ts";

const CAPTURED_AT = new Date("2026-12-24T06:40:05Z");
const DATABASE = Buffer.alloc(512 * 40, "secret-value ");

/** A database followed by its SHA-256, as etcd streams it. */
function snapshotBytes(database: Buffer = DATABASE): Buffer {
  const digest = createHash("sha256").update(database).digest();
  return Buffer.concat([database, digest]);
}

function memoryStore(keys: string[] = []) {
  const objects = new Map<string, Uint8Array>(
    keys.map((key) => [key, new Uint8Array()]),
  );
  const store: SnapshotStore = {
    put: async (key, body) => {
      objects.set(key, body);
    },
    list: async () => [...objects.keys()],
    remove: async (key) => {
      objects.delete(key);
    },
  };
  return { objects, store };
}

let workDirectory: string;

beforeEach(async () => {
  workDirectory = await mkdtemp(path.join(tmpdir(), "etcd-snapshot-test-"));
  etcdSnapshotLastSuccessTimestampSeconds.reset();
});

afterEach(async () => {
  await rm(workDirectory, { recursive: true, force: true });
});

async function capture(
  contents: Buffer,
  recipient: string,
  store: SnapshotStore,
) {
  const stages: string[] = [];
  const receipt = await captureSnapshot(
    {
      signal: new AbortController().signal,
      onProgress: ({ stage }) => stages.push(stage),
    },
    {
      environment: {
        ETCD_SNAPSHOT_AGE_RECIPIENT: recipient,
        ETCD_SNAPSHOT_WORK_DIR: workDirectory,
      },
      store,
      now: () => CAPTURED_AT,
      take: async (file) => {
        await Bun.write(file, contents);
        return { revision: 4242, keys: 17 };
      },
    },
  );
  return { receipt, stages };
}

async function lastSuccess(): Promise<number | undefined> {
  const metric = await etcdSnapshotLastSuccessTimestampSeconds.get();
  return metric.values[0]?.value;
}

describe("capturing a snapshot", () => {
  test("stores ciphertext that only the private identity turns back into the snapshot", async () => {
    const identity = await generateHybridIdentity();
    const { objects, store } = memoryStore();

    const { receipt, stages } = await capture(
      snapshotBytes(),
      await identityToRecipient(identity),
      store,
    );

    expect(stages).toEqual(["snapshot", "verify", "encrypt", "upload"]);
    expect(receipt.key).toBe("torvalds/2026-12-24T064005Z-r4242.db.zst.age");
    const stored = objects.get(receipt.key);
    if (stored === undefined) throw new Error("Nothing was stored");
    expect(receipt.storedBytes).toBe(stored.byteLength);
    expect(Buffer.from(stored).includes("secret-value")).toBe(false);

    const decrypter = new Decrypter();
    decrypter.addIdentity(identity);
    const restored = zstdDecompressSync(await decrypter.decrypt(stored));
    expect(restored.equals(snapshotBytes())).toBe(true);

    expect(await lastSuccess()).toBe(CAPTURED_AT.getTime() / 1000);
    const size = await etcdSnapshotStoredBytes.get();
    expect(size.values[0]?.value).toBe(stored.byteLength);
    expect(await readdir(workDirectory)).toEqual([]);
  });

  test("uploads nothing and removes the plaintext when the digest does not match", async () => {
    const damaged = snapshotBytes();
    damaged[100] = 0;
    const { objects, store } = memoryStore();
    const recipient = await identityToRecipient(await generateHybridIdentity());

    await expect(capture(damaged, recipient, store)).rejects.toThrow(
      "does not match its SHA-256",
    );
    expect(objects.size).toBe(0);
    expect(await lastSuccess()).not.toBe(CAPTURED_AT.getTime() / 1000);
    expect(await readdir(workDirectory)).toEqual([]);
  });

  test("a failed upload is not recorded as a success", async () => {
    const { store } = memoryStore();
    const recipient = await identityToRecipient(await generateHybridIdentity());
    const failing: SnapshotStore = {
      ...store,
      put: () => Promise.reject(new Error("503")),
    };

    await expect(capture(snapshotBytes(), recipient, failing)).rejects.toThrow(
      "503",
    );
    expect(await lastSuccess()).not.toBe(CAPTURED_AT.getTime() / 1000);
  });

  test("refuses a classical recipient", async () => {
    const recipient = await identityToRecipient(await generateX25519Identity());
    await expect(
      capture(snapshotBytes(), recipient, memoryStore().store),
    ).rejects.toThrow("age1pq1");
  });
});

const info = (revision: number, keys: number) =>
  `etcd snapshot saved to "x" (1 bytes)\nsnapshot info: hash 00ab12cd, revision ${String(revision)}, total keys ${String(keys)}, total size 512\n`;

describe("snapshot checks", () => {
  test("a file cut short has no digest where one belongs", async () => {
    const file = path.join(workDirectory, "short.db");
    await Bun.write(file, snapshotBytes().subarray(0, 5000));
    await expect(verifySnapshotDigest(file)).rejects.toThrow(
      "Not an etcd snapshot",
    );
  });

  test("reads the revision and refuses an empty database", () => {
    expect(parseSnapshotInfo(info(91, 12))).toEqual({ revision: 91, keys: 12 });
    expect(() => parseSnapshotInfo(info(1, 0))).toThrow("no keys");
    expect(() => parseSnapshotInfo("")).toThrow("no snapshot revision");
  });
});

/** `count` six-hourly keys, newest first, ending `newestAgeDays` ago. */
const sixHourly = (count: number, newestAgeDays: number): string[] =>
  Array.from({ length: count }, (_, index) =>
    snapshotKey(
      new Date(
        CAPTURED_AT.getTime() -
          newestAgeDays * 86_400_000 -
          index * 6 * 3_600_000,
      ),
      1000 - index,
    ),
  );

describe("retention", () => {
  test("a steady schedule expires only what is past 14 days", () => {
    const keys = sixHourly(58, 0);
    expect(expiredSnapshots(keys, CAPTURED_AT)).toEqual([keys[57]]);
  });

  test("keeps the newest snapshots however old they are", () => {
    const keys = sixHourly(MINIMUM_KEPT + 2, 400);
    expect(expiredSnapshots(keys, CAPTURED_AT)).toEqual([
      keys[MINIMUM_KEPT + 1],
      keys[MINIMUM_KEPT],
    ]);
    expect(expiredSnapshots(keys.slice(0, MINIMUM_KEPT), CAPTURED_AT)).toEqual(
      [],
    );
  });

  test("bounds one run and starts with the oldest", () => {
    const keys = sixHourly(100, 30);
    expect(expiredSnapshots(keys, CAPTURED_AT)).toEqual(
      keys.slice(-MAXIMUM_DELETED_PER_RUN).toReversed(),
    );
  });

  test("never deletes an object it did not write", async () => {
    const foreign = [
      "torvalds/notes.txt",
      "torvalds/2020-01-01T000000Z-r1.db.zst.age.bak",
      "liskov/2020-01-01T000000Z-r1.db.zst.age",
    ];
    const own = sixHourly(MINIMUM_KEPT + 1, 30);
    const { objects, store } = memoryStore([...foreign, ...own]);

    const removed = await pruneSnapshots(
      new AbortController().signal,
      store,
      CAPTURED_AT,
    );

    expect(removed).toEqual([own[MINIMUM_KEPT]]);
    expect([...objects.keys()]).toEqual([
      ...foreign,
      ...own.slice(0, MINIMUM_KEPT),
    ]);
  });
});
