import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { reportReceiptStore } from "./report-object-store.ts";

const KEYS = [
  "S3_ENDPOINT",
  "AWS_ACCESS_KEY_ID",
  "AWS_ACCESS_KEY_ID_FILE",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SECRET_ACCESS_KEY_FILE",
  "AWS_SESSION_TOKEN",
] as const;

const saved = new Map<string, string | undefined>();
let scratchDir: string | undefined;

function setEnv(name: (typeof KEYS)[number], value: string | undefined): void {
  if (!saved.has(name)) {
    saved.set(name, Bun.env[name]);
  }
  if (value === undefined) {
    Reflect.deleteProperty(Bun.env, name);
  } else {
    Reflect.set(Bun.env, name, value);
  }
}

afterEach(async () => {
  for (const [key, value] of saved) {
    if (value === undefined) {
      Reflect.deleteProperty(Bun.env, key);
    } else {
      Reflect.set(Bun.env, key, value);
    }
  }
  saved.clear();
  if (scratchDir !== undefined) {
    await rm(scratchDir, { recursive: true, force: true });
    scratchDir = undefined;
  }
});

describe("reportReceiptStore credentials", () => {
  test("reads S3 credentials from AWS_*_FILE secret mounts when direct env vars are unset", async () => {
    scratchDir = await mkdtemp(path.join(tmpdir(), "report-object-store-"));
    const accessKeyFile = path.join(scratchDir, "access-key-id");
    const secretKeyFile = path.join(scratchDir, "secret-access-key");
    await Bun.write(accessKeyFile, "file-access-key\n");
    await Bun.write(secretKeyFile, "file-secret-key\n");

    setEnv(
      "S3_ENDPOINT",
      "http://seaweedfs-s3.seaweedfs.svc.cluster.local:8333",
    );
    setEnv("AWS_ACCESS_KEY_ID", undefined);
    setEnv("AWS_SECRET_ACCESS_KEY", undefined);
    setEnv("AWS_SESSION_TOKEN", undefined);
    setEnv("AWS_ACCESS_KEY_ID_FILE", accessKeyFile);
    setEnv("AWS_SECRET_ACCESS_KEY_FILE", secretKeyFile);

    const store = reportReceiptStore();
    const resolved = await store.client.config.credentials();
    expect(resolved.accessKeyId).toBe("file-access-key");
    expect(resolved.secretAccessKey).toBe("file-secret-key");
  });

  test("rejects an empty AWS_*_FILE secret mount", async () => {
    scratchDir = await mkdtemp(path.join(tmpdir(), "report-object-store-"));
    const emptyFile = path.join(scratchDir, "access-key-id");
    await Bun.write(emptyFile, "   \n");

    setEnv(
      "S3_ENDPOINT",
      "http://seaweedfs-s3.seaweedfs.svc.cluster.local:8333",
    );
    setEnv("AWS_ACCESS_KEY_ID", undefined);
    setEnv("AWS_SECRET_ACCESS_KEY", "direct-secret");
    setEnv("AWS_ACCESS_KEY_ID_FILE", emptyFile);

    const store = reportReceiptStore();
    await expect(store.client.config.credentials()).rejects.toThrow(
      "AWS_ACCESS_KEY_ID_FILE points to an empty secret file",
    );
  });

  test("fails loudly when neither direct env var nor file env var is configured", () => {
    setEnv(
      "S3_ENDPOINT",
      "http://seaweedfs-s3.seaweedfs.svc.cluster.local:8333",
    );
    setEnv("AWS_ACCESS_KEY_ID", undefined);
    setEnv("AWS_ACCESS_KEY_ID_FILE", undefined);
    setEnv("AWS_SECRET_ACCESS_KEY", undefined);
    setEnv("AWS_SECRET_ACCESS_KEY_FILE", undefined);

    expect(() => reportReceiptStore()).toThrow(
      "AWS_ACCESS_KEY_ID (or AWS_ACCESS_KEY_ID_FILE) is required for report receipt storage",
    );
  });
});
