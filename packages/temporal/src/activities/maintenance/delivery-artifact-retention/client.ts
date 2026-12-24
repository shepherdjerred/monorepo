import {
  DeleteObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  type S3Client,
} from "@aws-sdk/client-s3";
import { createDeliveryClient } from "@shepherdjerred/delivery/client";
import { RETENTION_BUCKET } from "@shepherdjerred/delivery/artifact-retention-contract";
import type { ListedArchive } from "#shared/delivery-artifact-retention/types.ts";
import type { RetentionDependencies, RetentionStore } from "./core.ts";

type Environment = Readonly<Record<string, string | undefined>>;
const EVALUATE_TIMEOUT_MS = 60_000;

function complete(
  key: string | undefined,
  size: number | undefined,
  lastModified: Date | undefined,
  etag: string | undefined,
): ListedArchive {
  if (
    key === undefined ||
    size === undefined ||
    lastModified === undefined ||
    etag === undefined
  )
    throw new Error(
      `${RETENTION_BUCKET} described ${key ?? "an object"} incompletely`,
    );
  return { key, size, lastModified: lastModified.toISOString(), etag };
}

export function retentionStore(client: Pick<S3Client, "send">): RetentionStore {
  return {
    async list(token) {
      const page = await client.send(
        new ListObjectsV2Command({
          Bucket: RETENTION_BUCKET,
          ...(token === undefined ? {} : { ContinuationToken: token }),
        }),
      );
      if (
        page.IsTruncated === undefined ||
        page.IsTruncated !== (page.NextContinuationToken !== undefined)
      )
        throw new Error(`${RETENTION_BUCKET} listing does not say if it ends`);
      return {
        objects: (page.Contents ?? []).map((object) =>
          complete(object.Key, object.Size, object.LastModified, object.ETag),
        ),
        nextToken: page.NextContinuationToken,
      };
    },
    async head(key) {
      const head = await client.send(
        new HeadObjectCommand({ Bucket: RETENTION_BUCKET, Key: key }),
      );
      return complete(key, head.ContentLength, head.LastModified, head.ETag);
    },
    // One request per object: SeaweedFS 4.55 holds its lock on a key across a
    // DeleteObject's ETag check, but not across a DeleteObjects batch's. It
    // ignores the last-modified and size conditions.
    async delete({ key, etag }) {
      try {
        await client.send(
          new DeleteObjectCommand({
            Bucket: RETENTION_BUCKET,
            Key: key,
            IfMatch: etag,
          }),
        );
        return "deleted";
      } catch (error: unknown) {
        if (error instanceof Error && error.name === "PreconditionFailed")
          return "changed";
        throw error;
      }
    },
  };
}

/** The read-scoped identity suffices: evaluating retention changes nothing. */
export function retentionEvaluator(
  env: Environment = Bun.env,
  transport: NonNullable<
    Parameters<typeof createDeliveryClient>[0]["fetch"]
  > = fetch,
): RetentionDependencies["evaluate"] {
  const baseUrl = env["DELIVERY_API_URL"];
  const token = env["DELIVERY_READ_TOKEN"];
  if (
    baseUrl === undefined ||
    baseUrl === "" ||
    token === undefined ||
    token === ""
  )
    throw new Error(
      "DELIVERY_API_URL and DELIVERY_READ_TOKEN are required for artifact retention",
    );
  const client = createDeliveryClient({
    baseUrl,
    headers: { Authorization: `Bearer ${token}` },
    fetch: (url, init) =>
      transport(url, {
        ...init,
        signal: AbortSignal.timeout(EVALUATE_TIMEOUT_MS),
      }),
  });
  return (request) => client.evaluateArtifactRetention(request);
}
