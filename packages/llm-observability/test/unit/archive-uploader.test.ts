import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  readArchiveObject,
  type ArchiveConfig,
} from "#src/archive-uploader.ts";

const config: ArchiveConfig = {
  bucket: "llm-archive",
  prefix: "llm",
  region: "us-east-1",
  endpoint: "http://localhost:9000",
  accessKeyId: "key",
  secretAccessKey: "secret",
  sessionToken: undefined,
  forcePathStyle: true,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

function requireRequest(input: unknown): Request {
  if (!(input instanceof Request)) {
    throw new TypeError("Expected fetch to receive a Request");
  }
  return input;
}

describe("archive S3 reader", () => {
  test("downloads and decompresses archive objects", async () => {
    const requests: Request[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        requests.push(requireRequest(input));
        return new Response(gzipSync('{"stored":true}'), { status: 200 });
      }),
    );

    await expect(
      readArchiveObject(config, "archive/object.json.gz"),
    ).resolves.toBe('{"stored":true}');
    expect(requests[0]?.method).toBe("GET");
    expect(requests[0]?.signal).toBeInstanceOf(AbortSignal);
  });

  test("returns undefined for missing archive objects", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(undefined, { status: 404 })),
    );

    await expect(
      readArchiveObject(config, "missing.json.gz"),
    ).resolves.toBeUndefined();
  });

  test("rejects storage failures", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(undefined, { status: 500, statusText: "Server Error" }),
      ),
    );

    await expect(
      readArchiveObject(config, "archive/object.json.gz"),
    ).rejects.toThrow("S3 archive read failed (500): Server Error");
  });
});
