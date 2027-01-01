import { describe, expect, test } from "vitest";
import {
  DEFAULT_S3_REGION,
  createOptionalSeaweedS3Client,
  createS3AbortSignal,
  createS3Client,
  createSeaweedS3ClientFromEnv,
} from "./client.ts";

describe("createS3Client", () => {
  test("applies default region and path-style addressing", async () => {
    const client = createS3Client({
      endpoint: "http://seaweedfs.test:8333",
      credentials: { accessKeyId: "id", secretAccessKey: "secret" },
    });

    expect(await client.config.region()).toBe(DEFAULT_S3_REGION);
    expect(client.config.forcePathStyle).toBe(true);
    const credentials = await client.config.credentials();
    expect(credentials.accessKeyId).toBe("id");
    expect(credentials.secretAccessKey).toBe("secret");
  });

  test("honors explicit region, forcePathStyle, and checksum overrides", async () => {
    const client = createS3Client({
      endpoint: "https://s3.us-west-004.backblazeb2.com",
      region: "us-west-004",
      forcePathStyle: false,
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      credentials: { accessKeyId: "key", secretAccessKey: "secret" },
    });

    expect(await client.config.region()).toBe("us-west-004");
    expect(client.config.forcePathStyle).toBe(false);
    expect(await client.config.requestChecksumCalculation()).toBe(
      "WHEN_REQUIRED",
    );
    expect(await client.config.responseChecksumValidation()).toBe(
      "WHEN_REQUIRED",
    );
  });
});

describe("createSeaweedS3ClientFromEnv", () => {
  test("resolves required env vars, session token, region, and forcePathStyle", async () => {
    const client = createSeaweedS3ClientFromEnv({
      S3_ENDPOINT: " http://seaweedfs-s3.seaweedfs:8333 ",
      AWS_ACCESS_KEY_ID: " ak ",
      AWS_SECRET_ACCESS_KEY: " sk ",
      AWS_SESSION_TOKEN: " st ",
      S3_REGION: "us-west-2",
      S3_FORCE_PATH_STYLE: "false",
    });

    expect(await client.config.region()).toBe("us-west-2");
    expect(client.config.forcePathStyle).toBe(false);
    const credentials = await client.config.credentials();
    expect(credentials).toMatchObject({
      accessKeyId: "ak",
      secretAccessKey: "sk",
      sessionToken: "st",
    });
  });

  test.each(["S3_ENDPOINT", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"])(
    "throws loudly when %s is missing",
    (missingKey) => {
      const env: Record<string, string> = {
        S3_ENDPOINT: "http://seaweedfs-s3.seaweedfs:8333",
        AWS_ACCESS_KEY_ID: "ak",
        AWS_SECRET_ACCESS_KEY: "sk",
      };
      Reflect.deleteProperty(env, missingKey);
      expect(() =>
        createSeaweedS3ClientFromEnv(env, { purpose: "unit test" }),
      ).toThrow(`${missingKey} is required for unit test`);
    },
  );
});

describe("createOptionalSeaweedS3Client", () => {
  test("returns undefined when any required variable is missing or blank", () => {
    expect(createOptionalSeaweedS3Client({})).toBeUndefined();
    expect(
      createOptionalSeaweedS3Client({
        S3_ENDPOINT: "http://seaweedfs-s3.seaweedfs:8333",
        AWS_ACCESS_KEY_ID: "   ",
        AWS_SECRET_ACCESS_KEY: "sk",
      }),
    ).toBeUndefined();
  });

  test("returns an S3Client when required variables are set", async () => {
    const client = createOptionalSeaweedS3Client({
      S3_ENDPOINT: "http://seaweedfs-s3.seaweedfs:8333",
      AWS_ACCESS_KEY_ID: "ak",
      AWS_SECRET_ACCESS_KEY: "sk",
    });

    expect(client).toBeDefined();
    expect(await client?.config.region()).toBe(DEFAULT_S3_REGION);
  });
});

describe("createS3AbortSignal", () => {
  test("propagates cancellation from parentSignal", () => {
    const controller = new AbortController();
    const signal = createS3AbortSignal(60_000, controller.signal);
    expect(signal.aborted).toBe(false);
    controller.abort(new Error("cancelled"));
    expect(signal.aborted).toBe(true);
  });
});
