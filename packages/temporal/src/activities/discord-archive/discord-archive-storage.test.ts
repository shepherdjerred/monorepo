import { S3Client } from "@aws-sdk/client-s3";
import { describe, expect, test, vi } from "vitest";
import { discordArchiveStorageIntegrityFailuresTotal } from "#observability/metrics-discord-archive.ts";
import { StoredObjectSchema } from "#shared/discord-archive/discord-archive-schemas.ts";
import { discordRequestLeaseDelayMs } from "#shared/discord-archive/discord-rate-limit.ts";
import type { CorpusStore } from "./discord-archive-store.ts";
import { isTransientStorageError } from "#shared/infra/s3.ts";
import {
  LatestSnapshotPointerSchema,
  latestSnapshotPointerNeedsUpdate,
  readObject,
  readRequiredObject,
} from "./discord-archive-storage.ts";

function pointer(input: { snapshotId: string; publishedAt: string }) {
  return LatestSnapshotPointerSchema.parse({
    schemaVersion: 1,
    guildId: "1",
    snapshotId: input.snapshotId,
    snapshotKey: `snapshots/${input.snapshotId}.json`,
    snapshotSha256: "0".repeat(64),
    publishedAt: input.publishedAt,
  });
}

describe("Discord archive latest snapshot pointer", () => {
  test("allows only monotonic, idempotent publication", () => {
    const older = pointer({
      snapshotId: "00000000-0000-4000-8000-000000000001",
      publishedAt: "2026-01-01T00:00:00.000Z",
    });
    const newer = pointer({
      snapshotId: "00000000-0000-4000-8000-000000000002",
      publishedAt: "2026-01-02T00:00:00.000Z",
    });

    expect(latestSnapshotPointerNeedsUpdate(undefined, older)).toBe(true);
    expect(latestSnapshotPointerNeedsUpdate(older, older)).toBe(false);
    expect(latestSnapshotPointerNeedsUpdate(older, newer)).toBe(true);
    expect(() => latestSnapshotPointerNeedsUpdate(newer, older)).toThrow(
      "backward",
    );
  });

  test("rejects different snapshots at the same publication instant", () => {
    const first = pointer({
      snapshotId: "00000000-0000-4000-8000-000000000001",
      publishedAt: "2026-01-01T00:00:00.000Z",
    });
    const second = pointer({
      snapshotId: "00000000-0000-4000-8000-000000000002",
      publishedAt: "2026-01-01T00:00:00.000Z",
    });

    expect(() => latestSnapshotPointerNeedsUpdate(first, second)).toThrow(
      "conflicting",
    );
  });
});

describe("Discord archive transient storage errors", () => {
  test("recognizes transient connection failures", () => {
    for (const code of [
      "ECONNREFUSED",
      "ECONNRESET",
      "ETIMEDOUT",
      "EAI_AGAIN",
      "ENOTFOUND",
    ]) {
      expect(isTransientStorageError(new Error(code))).toBe(true);
    }
  });

  test("recognizes a reset carried only on the error code", () => {
    // The shape Bun's AWS SDK produces when SeaweedFS closes the socket
    // mid-request: neither the name nor the message names the syscall.
    const error = Object.assign(
      new Error(
        "The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch()",
      ),
      { name: "TimeoutError", code: "ECONNRESET" },
    );
    expect(isTransientStorageError(error)).toBe(true);
  });

  test("recognizes a reset wrapped in a cause chain", () => {
    const wrapped = new Error("failed to read the latest snapshot pointer", {
      cause: Object.assign(new Error("socket hang up"), {
        code: "ECONNRESET",
      }),
    });
    expect(isTransientStorageError(wrapped)).toBe(true);
  });

  test("terminates on a self-referential cause chain", () => {
    const looped = new Error("invalid snapshot JSON");
    looped.cause = looped;
    expect(isTransientStorageError(looped)).toBe(false);
  });

  test("recognizes retryable HTTP responses", () => {
    for (const statusCode of [408, 429, 500, 503]) {
      const error = Object.assign(new Error(`HTTP ${String(statusCode)}`), {
        $metadata: { httpStatusCode: statusCode },
      });
      expect(isTransientStorageError(error)).toBe(true);
    }
  });

  test("does not retry permanent storage failures", () => {
    for (const statusCode of [401, 403, 404]) {
      const error = Object.assign(new Error(`HTTP ${String(statusCode)}`), {
        $metadata: { httpStatusCode: statusCode },
      });
      expect(isTransientStorageError(error)).toBe(false);
    }
    expect(isTransientStorageError(new Error("invalid snapshot JSON"))).toBe(
      false,
    );
  });
});

describe("Discord archive stored object receipt", () => {
  test("requires one matching SeaweedFS receipt", () => {
    const stored = StoredObjectSchema.parse({
      key: "seed/archive.zip",
      sha256: "a".repeat(64),
      receipt: {
        store: "seaweedfs",
        bucket: "glitter-discord-corpus",
        key: "seed/archive.zip",
        sha256: "a".repeat(64),
        etag: "etag",
        writtenAt: "2026-01-01T00:00:00.000Z",
      },
    });

    expect(stored.receipt.store).toBe("seaweedfs");
    expect(() =>
      StoredObjectSchema.parse({
        ...stored,
        receipt: { ...stored.receipt, sha256: "b".repeat(64) },
      }),
    ).toThrow("storage receipt key and checksum must match");
    expect(() =>
      StoredObjectSchema.parse({
        ...stored,
        receipt: { ...stored.receipt, store: "r2" },
      }),
    ).toThrow();
  });
});

describe("Discord archive required reads", () => {
  test("counts missing required objects but not optional misses", async () => {
    let requestCount = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        requestCount += 1;
        return new Response(
          '<?xml version="1.0" encoding="UTF-8"?><Error><Code>NoSuchKey</Code><Message>missing</Message></Error>',
          {
            status: 404,
            headers: { "content-type": "application/xml" },
          },
        );
      },
    });
    const client = new S3Client({
      endpoint: server.url.href,
      forcePathStyle: true,
      region: "us-east-1",
      credentials: {
        accessKeyId: "test",
        secretAccessKey: "test",
      },
    });
    const store: CorpusStore = {
      name: "seaweedfs",
      guild: "glitter-boys",
      bucket: "test",
      client,
    };
    const integrityFailure = vi.spyOn(
      discordArchiveStorageIntegrityFailuresTotal,
      "inc",
    );

    try {
      expect(
        await readObject({ store, key: "optional-cache-object.json" }),
      ).toBeUndefined();
      expect(integrityFailure).toHaveBeenCalledTimes(0);
      await expect(
        readRequiredObject({ store, key: "required-manifest.json" }),
      ).rejects.toThrow(
        "seaweedfs is missing required object: required-manifest.json",
      );
      expect(integrityFailure).toHaveBeenCalledTimes(1);
      expect(integrityFailure).toHaveBeenCalledWith({ guild: "glitter-boys" });
      expect(requestCount).toBe(2);
    } finally {
      integrityFailure.mockRestore();
      client.destroy();
      await server.stop(true);
    }
  });
});

describe("Discord distributed request lease", () => {
  test("waits until the persisted cross-process ceiling and never returns a negative delay", () => {
    expect(
      discordRequestLeaseDelayMs(
        "2026-01-01T00:00:01.000Z",
        Date.parse("2026-01-01T00:00:00.250Z"),
      ),
    ).toBe(750);
    expect(
      discordRequestLeaseDelayMs(
        "2026-01-01T00:00:01.000Z",
        Date.parse("2026-01-01T00:00:02.000Z"),
      ),
    ).toBe(0);
  });
});
