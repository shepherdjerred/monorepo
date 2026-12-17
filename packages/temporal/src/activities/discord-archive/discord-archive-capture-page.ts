import { z } from "zod/v4";
import {
  DiscordRateLimitSchema,
  IsoTimestampSchema,
} from "#shared/discord-archive/discord-archive-schemas.ts";
import { DiscordApiMessageSchema } from "#shared/discord-archive/discord-api-schemas.ts";
import type { CapturePageInput } from "#shared/discord-archive/discord-archive-activity-types.ts";
import type {
  DiscordRestClient,
  DiscordRestResponse,
} from "#shared/discord-archive/discord-rest-client.ts";
import { jsonBytes } from "./discord-archive-io.ts";
import type { CorpusStore } from "./discord-archive-store.ts";
import { putImmutableObject, readObject } from "./discord-archive-storage.ts";

const PersistedDiscordResponseSchema = z
  .object({
    schemaVersion: z.literal(1),
    requestedAt: IsoTimestampSchema,
    completedAt: IsoTimestampSchema,
    retryCount: z.number().int().nonnegative(),
    rateLimit: DiscordRateLimitSchema,
    rawBody: z.string(),
  })
  .strict();

function restoreDiscordResponse(
  bytes: Uint8Array,
): DiscordRestResponse<z.infer<typeof DiscordApiMessageSchema>[]> {
  const persisted = PersistedDiscordResponseSchema.parse(
    JSON.parse(new TextDecoder().decode(bytes)),
  );
  return {
    data: z.array(DiscordApiMessageSchema).parse(JSON.parse(persisted.rawBody)),
    rawBody: persisted.rawBody,
    requestedAt: persisted.requestedAt,
    completedAt: persisted.completedAt,
    retryCount: persisted.retryCount,
    rateLimit: persisted.rateLimit,
  };
}

export async function readOrCaptureDiscordPage(input: {
  request: CapturePageInput;
  guildId: string;
  store: CorpusStore;
  client: DiscordRestClient;
  /** Runs only when Discord must actually be called (not for a persisted response). */
  beforeFetch: () => Promise<void>;
}): Promise<DiscordRestResponse<z.infer<typeof DiscordApiMessageSchema>[]>> {
  const responseKey =
    `guilds/${input.guildId}/channels/${input.request.channelId}/` +
    `responses/${input.request.direction}/${input.request.requestId}.json`;
  const store = input.store;
  const persisted = await readObject({
    store,
    key: responseKey,
  });
  if (persisted !== undefined) {
    return restoreDiscordResponse(persisted);
  }
  await input.beforeFetch();
  const response = await input.client.getMessages({
    channelId: input.request.channelId,
    ...(input.request.before === undefined
      ? {}
      : { before: input.request.before }),
    ...(input.request.after === undefined
      ? {}
      : { after: input.request.after }),
  });
  await putImmutableObject({
    store,
    key: responseKey,
    body: jsonBytes({
      schemaVersion: 1,
      requestedAt: response.requestedAt,
      completedAt: response.completedAt,
      retryCount: response.retryCount,
      rateLimit: response.rateLimit,
      rawBody: response.rawBody,
    }),
    contentType: "application/json",
    writtenAt: response.completedAt,
  });
  return response;
}
