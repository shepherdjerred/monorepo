import {
  CURRENT_PROJECTION_SCHEMA_VERSION,
  type ChannelStateManifest,
  type CurrentMessage,
} from "#shared/discord-archive/discord-archive-schemas.ts";
import { projectionChecksum } from "#shared/discord-archive/discord-archive-projection.ts";
import type { ChannelStateResult } from "#shared/discord-archive/discord-archive-activity-types.ts";
import { writeChannelState } from "./discord-archive-io.ts";
import type { CorpusStore } from "./discord-archive-store.ts";

export function projectionStateFields(input: {
  projection: readonly CurrentMessage[];
  projectionObjectKey: string;
}): {
  uniqueMessageCount: number;
  oldestMessageId: string | null;
  newestMessageId: string | null;
  projectionObjectKey: string;
  projectionSha256: string;
  complete: true;
} {
  return {
    uniqueMessageCount: input.projection.length,
    oldestMessageId: input.projection[0]?.messageId ?? null,
    newestMessageId: input.projection.at(-1)?.messageId ?? null,
    projectionObjectKey: input.projectionObjectKey,
    projectionSha256: projectionChecksum(
      input.projection,
      CURRENT_PROJECTION_SCHEMA_VERSION,
    ),
    complete: true,
  };
}

export async function persistProjectionState(input: {
  store: CorpusStore;
  identity: {
    guildId: string;
    channelId: string;
    snapshotId: string;
    verifiedAt: string;
  };
  manifest: ChannelStateManifest;
  projection: readonly CurrentMessage[];
}): Promise<ChannelStateResult> {
  return await writeChannelState({
    store: input.store,
    guildId: input.identity.guildId,
    channelId: input.identity.channelId,
    snapshotId: input.identity.snapshotId,
    manifest: input.manifest,
    writtenAt: input.identity.verifiedAt,
    uniqueMessageCount: input.projection.length,
  });
}
