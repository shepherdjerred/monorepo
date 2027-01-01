import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  CANONICAL_S3_CLIENT_PACKAGE,
  findS3ClientOwnershipViolations,
} from "./check-s3-client-ownership.ts";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function createFixture(
  files: Readonly<Record<string, string>>,
): Promise<string> {
  const directory = await mkdtemp(
    path.join(tmpdir(), "temporal-s3-ownership-"),
  );
  temporaryDirectories.push(directory);
  for (const [relativePath, source] of Object.entries(files)) {
    const fullPath = path.join(directory, relativePath);
    await mkdir(path.dirname(fullPath), { recursive: true });
    await Bun.write(fullPath, source);
  }
  return directory;
}

describe("findS3ClientOwnershipViolations", () => {
  test("rejects direct new S3Client(...) in production modules", async () => {
    const root = await createFixture({
      "activities/example/store.ts": [
        'import { S3Client } from "@aws-sdk/client-s3";',
        'export const client = new S3Client({ region: "us-east-1" });',
      ].join("\n"),
    });

    await expect(findS3ClientOwnershipViolations([root])).resolves.toEqual([
      {
        file: `${root}/activities/example/store.ts`,
        rule: "direct-s3-client-construction",
      },
    ]);
  });

  test("allows callers using the canonical factory and ignores Bun.S3Client", async () => {
    const root = await createFixture({
      "activities/example/store.ts": [
        `import { createS3Client } from "${CANONICAL_S3_CLIENT_PACKAGE}";`,
        'export const client = createS3Client({ endpoint: "http://seaweedfs.test" });',
        'export const bunClient = new Bun.S3Client({ bucket: "b" });',
      ].join("\n"),
    });

    await expect(findS3ClientOwnershipViolations([root])).resolves.toEqual([]);
  });

  test("exempts unit tests and testing support helpers", async () => {
    const root = await createFixture({
      "activities/example/store.test.ts":
        'import { S3Client } from "@aws-sdk/client-s3"; export const c = new S3Client({});',
      "activities/example/testing/memory-store.ts":
        'import { S3Client } from "@aws-sdk/client-s3"; export const c = new S3Client({});',
    });

    await expect(findS3ClientOwnershipViolations([root])).resolves.toEqual([]);
  });
});
