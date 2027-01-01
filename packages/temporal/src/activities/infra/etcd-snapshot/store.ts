import { createHash } from "node:crypto";
import {
  DeleteObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { z } from "zod";
import { createS3Client } from "@shepherdjerred/ops-clients/s3/client.ts";
import { SNAPSHOT_PREFIX } from "./retention.ts";

const EnvironmentSchema = z.object({
  ETCD_SNAPSHOT_S3_ENDPOINT: z.url(),
  ETCD_SNAPSHOT_S3_REGION: z.string().min(1),
  ETCD_SNAPSHOT_S3_BUCKET: z.string().min(1),
  ETCD_SNAPSHOT_S3_ACCESS_KEY_ID: z.string().min(1),
  ETCD_SNAPSHOT_S3_SECRET_ACCESS_KEY: z.string().min(1),
});

/**
 * The offsite bucket. Its key lists, writes and deletes but cannot read, so
 * nothing here downloads an object.
 */
export type SnapshotStore = {
  readonly put: (
    key: string,
    body: Uint8Array,
    signal: AbortSignal,
  ) => Promise<void>;
  readonly list: (signal: AbortSignal) => Promise<string[]>;
  readonly remove: (key: string, signal: AbortSignal) => Promise<void>;
};

export function createSnapshotStore(
  environment: Readonly<Record<string, string | undefined>> = Bun.env,
): SnapshotStore {
  const config = EnvironmentSchema.parse(environment);
  const Bucket = config.ETCD_SNAPSHOT_S3_BUCKET;
  const client = createS3Client({
    endpoint: config.ETCD_SNAPSHOT_S3_ENDPOINT,
    region: config.ETCD_SNAPSHOT_S3_REGION,
    forcePathStyle: true,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    credentials: {
      accessKeyId: config.ETCD_SNAPSHOT_S3_ACCESS_KEY_ID,
      secretAccessKey: config.ETCD_SNAPSHOT_S3_SECRET_ACCESS_KEY,
    },
  });

  return {
    async put(key, body, abortSignal) {
      await client.send(
        new PutObjectCommand({
          Bucket,
          Key: key,
          Body: body,
          ContentLength: body.byteLength,
          // The server rejects a body that arrived damaged. A bucket with a
          // default retention also requires this header.
          ContentMD5: createHash("md5").update(body).digest("base64"),
          ContentType: "application/octet-stream",
        }),
        { abortSignal },
      );
      const listed = await client.send(
        new ListObjectsV2Command({ Bucket, Prefix: key }),
        { abortSignal },
      );
      const stored = listed.Contents?.find((object) => object.Key === key);
      if (stored?.Size !== body.byteLength) {
        throw new Error(`Uploaded snapshot ${key} is missing or truncated`);
      }
    },

    async list(abortSignal) {
      const keys: string[] = [];
      let continuationToken: string | undefined;
      do {
        const page = await client.send(
          new ListObjectsV2Command({
            Bucket,
            Prefix: SNAPSHOT_PREFIX,
            ContinuationToken: continuationToken,
          }),
          { abortSignal },
        );
        for (const { Key } of page.Contents ?? []) {
          if (Key !== undefined) {
            keys.push(Key);
          }
        }
        continuationToken = page.NextContinuationToken;
      } while (continuationToken !== undefined);
      return keys;
    },

    async remove(key, abortSignal) {
      await client.send(new DeleteObjectCommand({ Bucket, Key: key }), {
        abortSignal,
      });
    },
  };
}
