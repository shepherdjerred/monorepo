import { createHash } from "node:crypto";
import { afterEach, describe, expect, test } from "vitest";
import {
  BACKUPS_KEPT,
  expiredBackups,
  storeIrisBackup,
} from "./iris-backup.ts";

const NOW = new Date("2026-12-31T12:30:05.250Z");
const ARCHIVE = "age-encryption.org/v1\nexample ciphertext";
const TOKEN = "example-token";

let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(async () => {
  await server?.stop(true);
});

function memoryStore(keys: readonly string[] = []) {
  const objects = new Map<string, Uint8Array>(
    keys.map((key) => [key, new Uint8Array()]),
  );
  return {
    objects,
    store: {
      putBytes: async (key: string, body: Uint8Array) => {
        objects.set(key, body);
      },
      listKeys: async (prefix: string) =>
        [...objects.keys()].filter((key) => key.startsWith(prefix)),
      deleteKeys: async (expired: readonly string[]) => {
        for (const key of expired) objects.delete(key);
      },
    },
  };
}

function run(
  store: ReturnType<typeof memoryStore>["store"],
  options: { readonly body?: string; readonly sha256?: string } = {},
) {
  const body = options.body ?? ARCHIVE;
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) =>
      request.method === "POST" &&
      request.headers.get("Authorization") === `Bearer ${TOKEN}`
        ? new Response(body, {
            headers: {
              "X-Iris-Backup-Sha256":
                options.sha256 ??
                createHash("sha256").update(body).digest("hex"),
              "X-Iris-Backup-Files": "7",
              "X-Iris-Backup-Skipped": "1",
            },
          })
        : new Response("Unauthorized", { status: 401 }),
  });
  const stages: string[] = [];
  const onProgress = ({ stage }: { stage: string }) => stages.push(stage);
  return storeIrisBackup(new AbortController().signal, onProgress, {
    environment: {
      IRIS_BACKUP_URL: `http://127.0.0.1:${String(server.port)}/backup`,
      IRIS_BACKUP_TOKEN: TOKEN,
      IRIS_BACKUP_S3_BUCKET: "example",
    },
    store,
    now: () => NOW,
  });
}

describe("storing an Iris backup", () => {
  test("stores the archive unchanged under its time", async () => {
    const { objects, store } = memoryStore();
    const receipt = await run(store);
    expect(receipt).toEqual({
      key: "iris/2026-12-31T123005Z.tar.zst.age",
      bytes: ARCHIVE.length,
      files: 7,
      skippedScratchFiles: 1,
      expired: [],
    });
    expect(new TextDecoder().decode(objects.get(receipt.key))).toBe(ARCHIVE);
  });

  test("stores nothing when the archive is damaged or not encrypted", async () => {
    const { objects, store } = memoryStore();
    await expect(run(store, { sha256: "0".repeat(64) })).rejects.toThrow(
      "damaged",
    );
    await server?.stop(true);
    await expect(run(store, { body: "plain text" })).rejects.toThrow(
      "not encrypted",
    );
    expect(objects.size).toBe(0);
  });

  test("expires only its own oldest backups", () => {
    const keys = Array.from(
      { length: BACKUPS_KEPT + 2 },
      (_, day) =>
        `iris/2026-${String(Math.floor(day / 28) + 1).padStart(2, "0")}-${String((day % 28) + 1).padStart(2, "0")}T123000Z.tar.zst.age`,
    );
    expect(expiredBackups([...keys.toReversed(), "iris/notes.txt"])).toEqual(
      keys.slice(0, 2),
    );
    expect(expiredBackups(keys.slice(0, BACKUPS_KEPT))).toEqual([]);
  });
});
