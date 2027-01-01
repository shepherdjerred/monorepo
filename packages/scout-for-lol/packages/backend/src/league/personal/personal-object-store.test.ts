import { GetObjectCommand, S3ServiceException } from "@aws-sdk/client-s3";
import { beforeEach, describe, expect, test } from "vitest";
import { createS3PersonalObjectStore } from "#src/league/personal/personal-object-store.ts";
import { createS3Client } from "#src/storage/s3-client.ts";
import { resetS3TestState, s3Mock } from "#src/storage/s3-test-helpers.ts";

beforeEach(resetS3TestState);

function refuse(name: string): void {
  s3Mock.on(GetObjectCommand).rejects(
    new S3ServiceException({
      name,
      $fault: "client",
      $metadata: { httpStatusCode: 404 },
    }),
  );
}

describe("reading a saved game's file", () => {
  const store = createS3PersonalObjectStore(createS3Client(), "test-bucket");

  test.each(["NoSuchKey", "NotFound"])(
    "%s means there is no such file",
    async (name) => {
      refuse(name);
      expect(await store.read("personal/v1/games/a.json.zst")).toBeNull();
    },
  );

  test("a bucket that is gone is an error, not a missing file", async () => {
    refuse("NoSuchBucket");
    await expect(store.read("personal/v1/games/a.json.zst")).rejects.toThrow();
  });

  test.each(["at all", "after the first bytes"])(
    "a bucket that doesn't answer %s is given up on",
    async (when) => {
      s3Mock.restore();
      using server = Bun.serve({
        port: 0,
        fetch: async () => {
          if (when === "at all") await Promise.withResolvers<never>().promise;
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new Uint8Array([1]));
              },
            }),
            { headers: { "content-length": "9" } },
          );
        },
      });
      const hanging = createS3PersonalObjectStore(
        createS3Client({
          endpoint: server.url.href,
          region: "us-east-1",
          credentials: { accessKeyId: "test", secretAccessKey: "test" },
        }),
        "test-bucket",
        300,
      );
      await expect(
        hanging.read("personal/v1/games/a.json.zst"),
      ).rejects.toThrow(/timed out|aborted/iu);
      await server.stop(true);
    },
  );
});
