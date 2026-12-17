import { GetObjectCommand } from "@aws-sdk/client-s3";
import {
  DiscordRequestLeaseSchema,
  createDiscordRateLimitCoordinatorWithStorage,
  discordRateLimitLeaseKey,
  type DiscordRateLimitCoordinator,
  type DiscordRequestLease,
  type VersionedDiscordRequestLease,
} from "#shared/discord-archive/discord-rate-limit.ts";
import {
  createCoordinationStoreFromEnv,
  isNotFoundError,
  isPreconditionFailedError,
  putMutableJson,
  type CorpusStore,
} from "./discord-archive-store.ts";

async function readDiscordRequestLease(
  store: CorpusStore,
  key: string,
): Promise<VersionedDiscordRequestLease | undefined> {
  try {
    const response = await store.client.send(
      new GetObjectCommand({
        Bucket: store.bucket,
        Key: key,
      }),
    );
    if (response.Body === undefined || response.ETag === undefined) {
      throw new Error(
        `${store.name} returned incomplete Discord request lease metadata`,
      );
    }
    const bytes = await response.Body.transformToByteArray();
    return {
      etag: response.ETag,
      lease: DiscordRequestLeaseSchema.parse(
        JSON.parse(new TextDecoder().decode(bytes)),
      ),
    };
  } catch (error: unknown) {
    if (isNotFoundError(error)) {
      return undefined;
    }
    throw error;
  }
}

async function compareAndSwapDiscordRequestLease(input: {
  store: CorpusStore;
  key: string;
  expectedEtag: string | undefined;
  lease: DiscordRequestLease;
}): Promise<boolean> {
  try {
    await putMutableJson(
      input.store,
      input.key,
      DiscordRequestLeaseSchema.parse(input.lease),
      input.expectedEtag,
    );
    return true;
  } catch (error: unknown) {
    if (isPreconditionFailedError(error)) {
      return false;
    }
    throw error;
  }
}

/**
 * Coordinates every Discord REST request made with one application's token
 * through a compare-and-swap lease in the shared `discord-archive` bucket.
 */
export function createDiscordRateLimitCoordinator(
  applicationId: string,
): DiscordRateLimitCoordinator {
  const store = createCoordinationStoreFromEnv();
  const key = discordRateLimitLeaseKey(applicationId);
  return createDiscordRateLimitCoordinatorWithStorage({
    read: async () => await readDiscordRequestLease(store, key),
    compareAndSwap: async (input) =>
      await compareAndSwapDiscordRequestLease({ store, key, ...input }),
  });
}
