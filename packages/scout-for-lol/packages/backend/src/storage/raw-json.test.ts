import {
  GetObjectCommand,
  PutObjectCommand,
  S3ServiceException,
} from "@aws-sdk/client-s3";
import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { computeSha256Digest } from "./object-integrity.ts";
import {
  createPendingArchiveError,
  isTransientStorageError,
  PendingArchiveError,
  putImmutableRawJson,
  STALE_ARCHIVE_THRESHOLD_MS,
} from "./raw-json.ts";

function makeObject(payload = '{"ok":true}') {
  const bytes = new TextEncoder().encode(payload);
  return {
    key: "riot/observations/2026/12/06/id/digest.json",
    bytes,
    digest: computeSha256Digest(bytes),
  };
}

function s3Exception(statusCode: number, name = "S3Error"): S3ServiceException {
  return new S3ServiceException({
    name,
    $fault: statusCode >= 500 ? "server" : "client",
    $metadata: { httpStatusCode: statusCode },
    message: `HTTP ${statusCode.toString()}`,
  });
}

const AbortSignalOptionSchema = z.object({
  abortSignal: z.instanceof(AbortSignal),
});

type MockS3Response = {
  ETag?: string;
  ContentLength?: number;
  Body?: { transformToByteArray: () => Promise<Uint8Array> };
};

function makeClient() {
  const send =
    vi.fn<
      (
        command: PutObjectCommand | GetObjectCommand,
        options?: { abortSignal?: AbortSignal },
      ) => Promise<MockS3Response>
    >();
  return {
    send,
    client: {
      send: (
        command: PutObjectCommand | GetObjectCommand,
        options?: { abortSignal?: AbortSignal },
      ) => send(command, options),
    },
  };
}

describe("putImmutableRawJson", () => {
  test("retries transient AbortError up to 3 attempts and succeeds", async () => {
    const object = makeObject();
    const { client, send } = makeClient();
    send
      .mockRejectedValueOnce(new DOMException("Aborted", "AbortError"))
      .mockRejectedValueOnce(s3Exception(503, "ServiceUnavailable"))
      .mockResolvedValueOnce({});

    await putImmutableRawJson(client, "raw-bucket", object, {
      source: "riot",
      baseDelayMs: 0,
    });

    expect(send).toHaveBeenCalledTimes(3);
    for (const call of send.mock.calls) {
      expect(call[0]).toBeInstanceOf(PutObjectCommand);
      expect(call[1]).toEqual({ abortSignal: expect.any(AbortSignal) });
    }
  });

  test("throws after exhausting all 3 attempts on persistent transient errors", async () => {
    const object = makeObject();
    const { client, send } = makeClient();
    send.mockRejectedValue(new DOMException("Timed out", "TimeoutError"));

    await expect(
      putImmutableRawJson(client, "raw-bucket", object, {
        source: "riot",
        baseDelayMs: 0,
      }),
    ).rejects.toMatchObject({ name: "TimeoutError" });

    expect(send).toHaveBeenCalledTimes(3);
  });

  test("does not retry non-transient 403 S3 errors", async () => {
    const object = makeObject();
    const { client, send } = makeClient();
    send.mockRejectedValue(s3Exception(403, "AccessDenied"));

    await expect(
      putImmutableRawJson(client, "raw-bucket", object, {
        source: "riot",
        baseDelayMs: 0,
      }),
    ).rejects.toThrow("HTTP 403");

    expect(send).toHaveBeenCalledTimes(1);
  });

  test("verifies 412 PreconditionFailed using a fresh AbortSignal", async () => {
    const object = makeObject();
    const { client, send } = makeClient();
    send
      .mockRejectedValueOnce(s3Exception(412, "PreconditionFailed"))
      .mockResolvedValueOnce({
        ContentLength: object.bytes.length,
        Body: {
          transformToByteArray: async () => object.bytes,
        },
      });

    await putImmutableRawJson(client, "raw-bucket", object, {
      source: "riot",
      baseDelayMs: 0,
    });

    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]?.[0]).toBeInstanceOf(PutObjectCommand);
    expect(send.mock.calls[1]?.[0]).toBeInstanceOf(GetObjectCommand);
    const putSignal = AbortSignalOptionSchema.parse(
      send.mock.calls[0]?.[1],
    ).abortSignal;
    const getSignal = AbortSignalOptionSchema.parse(
      send.mock.calls[1]?.[1],
    ).abortSignal;
    expect(getSignal).not.toBe(putSignal);
  });

  test("fails immediately without retrying when 412 verification digest mismatches", async () => {
    const object = makeObject('{"expected":true}');
    const corrupted = new TextEncoder().encode('{"expected":false}');
    const { client, send } = makeClient();
    send
      .mockRejectedValueOnce(s3Exception(412, "PreconditionFailed"))
      .mockResolvedValueOnce({
        ContentLength: corrupted.length,
        Body: {
          transformToByteArray: async () => corrupted,
        },
      });

    await expect(
      putImmutableRawJson(client, "raw-bucket", object, {
        source: "riot",
        baseDelayMs: 0,
      }),
    ).rejects.toThrow("Stored raw evidence failed integrity verification");

    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe("isTransientStorageError & PendingArchiveError", () => {
  test("classifies transient vs non-transient errors accurately", () => {
    expect(
      isTransientStorageError(new DOMException("aborted", "AbortError")),
    ).toBe(true);
    expect(isTransientStorageError(s3Exception(503))).toBe(true);
    expect(isTransientStorageError(s3Exception(429))).toBe(true);
    expect(
      isTransientStorageError(
        Object.assign(new Error("dns"), { code: "EAI_AGAIN" }),
      ),
    ).toBe(true);
    expect(
      isTransientStorageError(
        new Error("wrapped", {
          cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }),
        }),
      ),
    ).toBe(true);

    expect(isTransientStorageError(s3Exception(403))).toBe(false);
    expect(
      isTransientStorageError(
        new Error("Raw evidence requires an object-store bucket"),
      ),
    ).toBe(false);
  });

  test("PendingArchiveError only escalates for stale rows or non-transient failures", () => {
    const transientFresh = createPendingArchiveError("pending", [
      { error: new DOMException("aborted", "AbortError"), ageMs: 5000 },
    ]);
    expect(transientFresh).toBeInstanceOf(AggregateError);
    expect(transientFresh).toBeInstanceOf(PendingArchiveError);
    expect(transientFresh.hasStaleRows).toBe(false);
    expect(transientFresh.hasNonTransientErrors).toBe(false);
    expect(transientFresh.shouldEscalate).toBe(false);

    const transientStale = createPendingArchiveError("pending", [
      {
        error: new DOMException("aborted", "AbortError"),
        ageMs: STALE_ARCHIVE_THRESHOLD_MS + 1,
      },
    ]);
    expect(transientStale.hasStaleRows).toBe(true);
    expect(transientStale.shouldEscalate).toBe(true);

    const nonTransientFresh = createPendingArchiveError("pending", [
      { error: new Error("Missing bucket"), ageMs: 1000 },
    ]);
    expect(nonTransientFresh.hasNonTransientErrors).toBe(true);
    expect(nonTransientFresh.shouldEscalate).toBe(true);
  });
});
