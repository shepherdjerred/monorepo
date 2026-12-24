import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { logTestEngineFailure } from "./failure.ts";
import type { TestEngineFetch } from "../test-engine-s3.ts";
import {
  uploadToTestEngine,
  type TestEngineUploadIdentity,
} from "../test-engine-upload.ts";

const SECRETS = {
  accessKeyId: "AKIAUPLOADTESTKEY",
  secretAccessKey: "upload-test-secret-key",
  token: "upload-test-ingest-token",
};

const JUNIT = `<testsuites><testsuite name="pkg-a" tests="1">
  <testcase classname="pkg-a" name="works" time="0.1"/>
</testsuite></testsuites>`;

const IDENTITY: TestEngineUploadIdentity = {
  workflow: "verify",
  pipeline: "777",
  commit: "c".repeat(40),
  startedAt: 1_700_000_000_000,
  finishedAt: 1_700_000_001_000,
  exitCode: 0,
};

let root = "";
let logged: string[] = [];

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "test-engine-failure-"));
  await mkdir(path.join(root, ".ci-reports/junit/pkg-a"), { recursive: true });
  await Bun.write(path.join(root, ".ci-reports/junit/pkg-a/v.xml"), JUNIT);
  logged = [];
  vi.spyOn(console, "error").mockImplementation((line: unknown) => {
    logged.push(String(line));
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

/** Upload with one failing layer; the other layer always answers 200. */
async function uploadWith(
  failing: "s3" | "ingest",
  respond: () => Promise<Response>,
  identity: TestEngineUploadIdentity = IDENTITY,
) {
  const fetchImpl: TestEngineFetch = (input) =>
    (input instanceof Request ? "s3" : "ingest") === failing
      ? respond()
      : Promise.resolve(new Response("{}"));
  const result = await uploadToTestEngine({
    root,
    identity,
    env: {
      TEST_ENGINE_INGEST_URL: "https://user:url-password@ingest.invalid",
      TEST_ENGINE_INGEST_TOKEN: SECRETS.token,
      SEAWEEDFS_HANDOFF_ACCESS_KEY_ID: SECRETS.accessKeyId,
      SEAWEEDFS_HANDOFF_SECRET_ACCESS_KEY: SECRETS.secretAccessKey,
    },
    fetchImpl,
  });
  for (const secret of [
    ...Object.values(SECRETS),
    "url-password",
    "Signature=",
  ])
    expect(logged.join("\n")).not.toContain(secret);
  return result;
}

/** An error whose message carries what a careless log line would leak. */
function leakyError(fields: { name?: string; code?: string }): Error {
  return Object.assign(
    new Error(
      `${SECRETS.secretAccessKey} https://h/?X-Amz-Signature=${SECRETS.token}`,
    ),
    fields,
  );
}

function s3Error(status: number, code: string): Response {
  return new Response(
    `<Error><Code>${code}</Code><Message>${SECRETS.accessKeyId}</Message></Error>`,
    { status },
  );
}

describe("S3 upload failures", () => {
  test.each([
    [403, "InvalidAccessKeyId", "authentication (HTTP 403 InvalidAccessKeyId)"],
    [
      403,
      "SignatureDoesNotMatch",
      "authentication (HTTP 403 SignatureDoesNotMatch)",
    ],
    [400, "ExpiredToken", "authentication (HTTP 400 ExpiredToken)"],
    [403, "AccessDenied", "authorization (HTTP 403 AccessDenied)"],
    [404, "NoSuchBucket", "server response (HTTP 404 NoSuchBucket)"],
    [500, "InternalError", "server response (HTTP 500 InternalError)"],
    // An unrecognized code is server-controlled text, so it is not echoed.
    [500, "SomethingUnlisted", "server response (HTTP 500)"],
  ])("classifies %i %s", async (status, code, expected) => {
    const result = await uploadWith("s3", () =>
      Promise.resolve(s3Error(status, code)),
    );

    expect(logged).toEqual([
      `Test Engine S3 upload to s3://test-engine/runs/777/verify/ failed: ${expected}; continuing`,
    ]);
    expect(result).toMatchObject({ s3Uploaded: false, ingestPosted: true });
  });

  test.each([
    [{ code: "ConnectionRefused" }, "network (ConnectionRefused)"],
    [{ name: "TimeoutError" }, "network (request timed out)"],
    [{}, "network (no response received)"],
  ])("classifies a rejected request %j", async (fields, expected) => {
    await uploadWith("s3", () => Promise.reject(leakyError(fields)));

    expect(logged[0]).toContain(`failed: ${expected}; continuing`);
  });

  test("stops reading an oversized error body", async () => {
    let chunks = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunks += 1;
        controller.enqueue(new Uint8Array(1024).fill(120));
      },
    });
    await uploadWith("s3", () =>
      Promise.resolve(new Response(body, { status: 503 })),
    );

    expect(chunks).toBeLessThan(10);
    expect(logged[0]).toContain("server response (HTTP 503)");
  });
});

describe("ingest failures", () => {
  test.each([
    [401, "authentication (HTTP 401)"],
    [403, "authorization (HTTP 403)"],
    [400, "invalid data (HTTP 400)"],
    [502, "server response (HTTP 502)"],
  ])("classifies HTTP %i", async (status, expected) => {
    const result = await uploadWith("ingest", () =>
      Promise.resolve(new Response(SECRETS.token, { status })),
    );

    expect(logged).toEqual([
      `Test Engine ingest POST to /api/ingest/run failed: ${expected}; continuing`,
    ]);
    expect(result).toMatchObject({ s3Uploaded: true, ingestPosted: false });
  });

  test("classifies a malformed ingest URL as invalid data without echoing it", async () => {
    const result = await uploadToTestEngine({
      root,
      identity: IDENTITY,
      env: { TEST_ENGINE_INGEST_URL: `not a url ${SECRETS.token}` },
    });

    expect(logged).toEqual([
      "Test Engine ingest POST to /api/ingest/run failed: invalid data (malformed URL (ERR_INVALID_URL)); continuing",
    ]);
    expect(result).toMatchObject({ skipped: false, ingestPosted: false });
  });

  test("classifies a rejected request as network", async () => {
    await uploadWith("ingest", () =>
      Promise.reject(leakyError({ code: "ECONNRESET" })),
    );

    expect(logged[0]).toContain("failed: network (ECONNRESET); continuing");
  });
});

function brokenBody(status: number): Promise<Response> {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.error(leakyError({ code: "ECONNRESET" }));
    },
  });
  return Promise.resolve(new Response(body, { status }));
}

describe("a response body that has already failed", () => {
  test("keeps the status of a refused ingest POST", async () => {
    await uploadWith("ingest", () => brokenBody(502));

    expect(logged).toEqual([
      "Test Engine ingest POST to /api/ingest/run failed: server response (HTTP 502); continuing",
    ]);
  });

  test.each(["s3", "ingest"] as const)(
    "does not fail an accepted %s upload",
    async (layer) => {
      const result = await uploadWith(layer, () => brokenBody(200));

      expect(logged).toEqual([]);
      expect(result).toMatchObject({ s3Uploaded: true, ingestPosted: true });
    },
  );
});

describe("local failures", () => {
  test("names the rejected fields, not their values, for an invalid payload", async () => {
    const result = await uploadWith(
      "s3",
      () => Promise.resolve(new Response("")),
      { ...IDENTITY, workflow: "" },
    );

    expect(logged).toEqual([
      "Test Engine report collection failed: invalid data (schema rejected workflow); continuing",
    ]);
    expect(result).toMatchObject({ skipped: false, s3Uploaded: false });
  });

  test("classifies a malformed S3 endpoint as invalid data", async () => {
    await uploadToTestEngine({
      root,
      identity: IDENTITY,
      env: {
        TEST_ENGINE_S3_ACCESS_KEY_ID: SECRETS.accessKeyId,
        TEST_ENGINE_S3_SECRET_ACCESS_KEY: SECRETS.secretAccessKey,
        TEST_ENGINE_S3_ENDPOINT: "not a url",
      },
    });

    expect(logged).toEqual([
      "Test Engine S3 upload to s3://test-engine/runs/777/verify/ failed: invalid data (malformed URL (ERR_INVALID_URL)); continuing",
    ]);
  });

  test("names the errno of an unreadable report without its path", () => {
    logTestEngineFailure(
      "coverage report read",
      leakyError({ code: "EACCES" }),
    );

    expect(logged).toEqual([
      "Test Engine coverage report read failed: invalid data (report file unreadable (EACCES)); continuing",
    ]);
  });

  test("does not echo an unclassified error or a schema message", () => {
    const rejected = z
      .strictObject({})
      .safeParse({ [SECRETS.accessKeyId]: true }).error;
    logTestEngineFailure("report collection", leakyError({}));
    logTestEngineFailure("report collection", rejected);

    expect(logged).toEqual([
      "Test Engine report collection failed: unexpected (uploader error); continuing",
      "Test Engine report collection failed: invalid data (schema rejected (root)); continuing",
    ]);
  });
});
