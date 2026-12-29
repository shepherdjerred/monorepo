import { describe, expect, it } from "vitest";
import type { Bootstrap } from "#infrastructure/bootstrap.ts";
import { createMetrics } from "#infrastructure/metrics.ts";
import {
  createObjectStore,
  meterObjectStore,
  parseListMultipartUploadsXml,
  signS3Request,
} from "#infrastructure/object-store.ts";
import { memoryObjectStore } from "#testing/memory-object-store.ts";

const CONFIG: Bootstrap = {
  DATABASE_URL: "postgres://user:pass@localhost:5432/artifacts",
  HOST: "127.0.0.1",
  PORT: 7440,
  S3_ENDPOINT: "http://seaweedfs-s3.seaweedfs.svc.cluster.local:8333",
  S3_BUCKET: "artifacts-blobs",
  S3_REGION: "us-east-1",
  AWS_ACCESS_KEY_ID: "AKIAEXAMPLE",
  AWS_SECRET_ACCESS_KEY: "secret-key-example",
  ARTIFACTS_APP_ORIGIN: "https://artifacts.example.test",
  ARTIFACTS_CONTENT_ORIGIN: "https://artifacts-content.example.test",
  ENVIRONMENT: "test",
};

describe("parseListMultipartUploadsXml", () => {
  it("parses uploads, decodes XML entities, and extracts pagination cursor", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ListMultipartUploadsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <Bucket>artifacts-blobs</Bucket>
  <NextKeyMarker>objects/b&amp;c</NextKeyMarker>
  <NextUploadIdMarker>up-2</NextUploadIdMarker>
  <IsTruncated>true</IsTruncated>
  <Upload>
    <Key>objects/a</Key>
    <UploadId>up-1</UploadId>
    <Initiated>2026-12-01T00:00:00.000Z</Initiated>
  </Upload>
  <Upload>
    <Key>objects/b&amp;c</Key>
    <UploadId>up-2</UploadId>
    <Initiated>2026-12-02T12:30:00.000Z</Initiated>
  </Upload>
</ListMultipartUploadsResult>`;
    const page = parseListMultipartUploadsXml(xml);
    expect(page).toEqual({
      uploads: [
        {
          key: "objects/a",
          uploadId: "up-1",
          initiated: new Date("2026-12-01T00:00:00.000Z"),
        },
        {
          key: "objects/b&c",
          uploadId: "up-2",
          initiated: new Date("2026-12-02T12:30:00.000Z"),
        },
      ],
      truncated: true,
      nextCursor: { keyMarker: "objects/b&c", uploadIdMarker: "up-2" },
    });
  });

  it("falls back to the last upload when truncated without explicit markers", () => {
    const xml = `<ListMultipartUploadsResult>
  <IsTruncated>true</IsTruncated>
  <NextKeyMarker/>
  <NextUploadIdMarker></NextUploadIdMarker>
  <Upload>
    <Key>objects/only</Key>
    <UploadId>up-only</UploadId>
    <Initiated>2026-12-01T00:00:00.000Z</Initiated>
  </Upload>
</ListMultipartUploadsResult>`;
    expect(parseListMultipartUploadsXml(xml)).toMatchObject({
      truncated: true,
      nextCursor: { keyMarker: "objects/only", uploadIdMarker: "up-only" },
    });
  });

  it("returns empty page with null cursor when there are no uploads", () => {
    const xml = `<ListMultipartUploadsResult><IsTruncated>false</IsTruncated></ListMultipartUploadsResult>`;
    expect(parseListMultipartUploadsXml(xml)).toEqual({
      uploads: [],
      truncated: false,
      nextCursor: null,
    });
  });
});

describe("signS3Request", () => {
  it("produces deterministic path-style SigV4 headers with RFC 3986 sorted query", () => {
    const request = signS3Request(CONFIG, {
      method: "GET",
      key: null,
      query: [
        ["uploads", ""],
        ["prefix", "objects/"],
        ["max-uploads", "500"],
      ],
      now: new Date("2026-12-22T12:00:00.000Z"),
    });
    expect(request.method).toBe("GET");
    expect(request.url).toBe(
      "http://seaweedfs-s3.seaweedfs.svc.cluster.local:8333/artifacts-blobs?max-uploads=500&prefix=objects%2F&uploads=",
    );
    expect(request.headers.get("x-amz-date")).toBe("20261222T120000Z");
    expect(request.headers.get("x-amz-content-sha256")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(request.headers.get("Authorization")).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\/20261222\/us-east-1\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/u,
    );
  });
});

describe("createObjectStore multipart operations", () => {
  it("lists and aborts multipart uploads with signed requests and treats 404 abort as idempotent", async () => {
    const seen: { method: string; url: string; auth: string | null }[] = [];
    const store = createObjectStore(CONFIG, {
      now: () => new Date("2026-12-22T12:00:00.000Z"),
      fetch: (request) => {
        seen.push({
          method: request.method,
          url: request.url,
          auth: request.headers.get("Authorization"),
        });
        if (request.method === "GET") {
          return Promise.resolve(
            new Response(
              `<ListMultipartUploadsResult>
                <IsTruncated>false</IsTruncated>
                <Upload>
                  <Key>objects/stale-1</Key>
                  <UploadId>id-1</UploadId>
                  <Initiated>2026-12-20T00:00:00.000Z</Initiated>
                </Upload>
              </ListMultipartUploadsResult>`,
              { status: 200 },
            ),
          );
        }
        if (request.url.includes("id-gone")) {
          return Promise.resolve(new Response("NoSuchUpload", { status: 404 }));
        }
        return Promise.resolve(new Response(null, { status: 204 }));
      },
    });

    const page = await store.listMultipartUploads(
      "objects/",
      { keyMarker: "objects/prev", uploadIdMarker: "id-0" },
      100,
    );
    expect(page.uploads).toHaveLength(1);
    expect(page.uploads[0]?.key).toBe("objects/stale-1");
    expect(seen[0]?.method).toBe("GET");
    expect(seen[0]?.url).toContain("key-marker=objects%2Fprev");
    expect(seen[0]?.url).toContain("upload-id-marker=id-0");
    expect(seen[0]?.auth).toMatch(/^AWS4-HMAC-SHA256 /u);

    await store.abortMultipartUpload("objects/stale-1", "id-1");
    expect(seen[1]?.method).toBe("DELETE");
    expect(seen[1]?.url).toBe(
      "http://seaweedfs-s3.seaweedfs.svc.cluster.local:8333/artifacts-blobs/objects/stale-1?uploadId=id-1",
    );

    // 404 NoSuchUpload is treated as already gone.
    await expect(
      store.abortMultipartUpload("objects/stale-1", "id-gone"),
    ).resolves.toBeUndefined();
  });

  it("meters list_multipart and abort_multipart failures", async () => {
    const metrics = createMetrics();
    const base = memoryObjectStore();
    const failing = meterObjectStore(
      {
        ...base,
        listMultipartUploads: () => Promise.reject(new Error("s3 list boom")),
        abortMultipartUpload: () => Promise.reject(new Error("s3 abort boom")),
      },
      metrics,
    );

    await expect(
      failing.listMultipartUploads("objects/", null, 10),
    ).rejects.toThrow("s3 list boom");
    await expect(
      failing.abortMultipartUpload("objects/a", "up-1"),
    ).rejects.toThrow("s3 abort boom");

    const lines = metrics.lines().join("\n");
    expect(lines).toContain('artifacts_s3_errors_total{op="list_multipart"} 1');
    expect(lines).toContain(
      'artifacts_s3_errors_total{op="abort_multipart"} 1',
    );
  });
});
