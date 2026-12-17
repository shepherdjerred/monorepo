import { z } from "zod/v4";
import {
  ChannelStateManifestSchema,
  GuildSnapshotSchema,
  Sha256Schema,
  type CurrentMessage,
  type GuildSnapshot,
} from "#shared/discord-archive/discord-archive-schemas.ts";
import {
  LatestSnapshotPointerSchema,
  readRequiredObject,
  readVerifiedObject,
} from "#activities/discord-archive/discord-archive-storage.ts";
import { createArchiveStore } from "#activities/discord-archive/discord-archive-store.ts";
import { parseProjectionNdjson } from "#shared/discord-archive/discord-archive-projection.ts";
import { glitterGuildProfile } from "#shared/discord-archive/guild-profiles.ts";

export const GlitterCorpusSnapshotPinSchema = z
  .object({
    snapshotId: z.uuid(),
    snapshotSha256: Sha256Schema,
  })
  .strict();
export type GlitterCorpusSnapshotPin = z.infer<
  typeof GlitterCorpusSnapshotPinSchema
>;

function parseJson(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder().decode(bytes));
}

export type VerifiedGlitterCorpus = {
  reference: {
    snapshotId: string;
    snapshotKey: string;
    snapshotSha256: string;
  };
  snapshot: GuildSnapshot;
  /** Messages still present in Discord; deleted tombstones are excluded. */
  messages: CurrentMessage[];
};

export type GlitterCorpusObjectReader = {
  readRequired: (key: string) => Promise<Uint8Array>;
  readVerified: (key: string, expectedSha256: string) => Promise<Uint8Array>;
};

async function resolveSnapshotReference(input: {
  guildId: string;
  snapshot: GlitterCorpusSnapshotPin | undefined;
  reader: GlitterCorpusObjectReader;
}): Promise<VerifiedGlitterCorpus["reference"]> {
  if (input.snapshot !== undefined) {
    return {
      snapshotId: input.snapshot.snapshotId,
      snapshotKey: `guilds/${input.guildId}/snapshots/${input.snapshot.snapshotId}.json`,
      snapshotSha256: input.snapshot.snapshotSha256,
    };
  }

  const pointerKey = `guilds/${input.guildId}/snapshots/latest.json`;
  const pointerBytes = await input.reader.readRequired(pointerKey);
  const pointer = LatestSnapshotPointerSchema.parse(parseJson(pointerBytes));
  if (pointer.guildId !== input.guildId) {
    throw new Error(
      `latest snapshot belongs to guild ${pointer.guildId}, expected ${input.guildId}`,
    );
  }
  return {
    snapshotId: pointer.snapshotId,
    snapshotKey: pointer.snapshotKey,
    snapshotSha256: pointer.snapshotSha256,
  };
}

async function loadVerifiedChannelProjection(input: {
  manifestObject: { key: string; sha256: string };
  guildId: string;
  reader: GlitterCorpusObjectReader;
  messageIds: Set<string>;
}): Promise<CurrentMessage[]> {
  const manifest = ChannelStateManifestSchema.parse(
    parseJson(
      await input.reader.readVerified(
        input.manifestObject.key,
        input.manifestObject.sha256,
      ),
    ),
  );
  const projection = parseProjectionNdjson(
    await input.reader.readVerified(
      manifest.projectionObjectKey,
      manifest.projectionSha256,
    ),
    manifest.schemaVersion,
  );
  if (projection.length !== manifest.uniqueMessageCount) {
    throw new Error(
      `projection count mismatch for channel ${manifest.channelId}`,
    );
  }
  for (const message of projection) {
    if (message.guildId !== input.guildId) {
      throw new Error(
        `projection message ${message.messageId} has the wrong guild`,
      );
    }
    if (message.channelId !== manifest.channelId) {
      throw new Error(
        `projection message ${message.messageId} has the wrong channel`,
      );
    }
    if (input.messageIds.has(message.messageId)) {
      throw new Error(
        `duplicate message ${message.messageId} across verified projections`,
      );
    }
    input.messageIds.add(message.messageId);
  }
  return projection;
}

export async function loadVerifiedGlitterCorpusWithReader(input: {
  guildId: string;
  snapshot?: GlitterCorpusSnapshotPin;
  reader: GlitterCorpusObjectReader;
}): Promise<VerifiedGlitterCorpus> {
  const guildId = z.string().regex(/^\d+$/u).parse(input.guildId);
  const snapshotPin =
    input.snapshot === undefined
      ? undefined
      : GlitterCorpusSnapshotPinSchema.parse(input.snapshot);
  const reference = await resolveSnapshotReference({
    guildId,
    snapshot: snapshotPin,
    reader: input.reader,
  });
  const snapshot = GuildSnapshotSchema.parse(
    parseJson(
      await input.reader.readVerified(
        reference.snapshotKey,
        reference.snapshotSha256,
      ),
    ),
  );
  if (snapshot.guildId !== guildId) {
    throw new Error(
      `snapshot ${snapshot.snapshotId} belongs to guild ${snapshot.guildId}, expected ${guildId}`,
    );
  }
  if (snapshot.snapshotId !== reference.snapshotId) {
    throw new Error(
      `snapshot object ${reference.snapshotKey} contains snapshot ${snapshot.snapshotId}`,
    );
  }

  const messages: CurrentMessage[] = [];
  const messageIds = new Set<string>();
  for (const manifestObject of snapshot.channelManifestObjects) {
    const channelMessages = await loadVerifiedChannelProjection({
      manifestObject,
      guildId: snapshot.guildId,
      reader: input.reader,
      messageIds,
    });
    messages.push(...channelMessages);
  }
  if (messages.length !== snapshot.uniqueMessageCount) {
    throw new Error(
      `snapshot count mismatch: expected ${String(snapshot.uniqueMessageCount)}, verified ${String(messages.length)}`,
    );
  }
  // The stored count includes tombstones, so verify against it before
  // excluding deleted messages from statistics and AI context.
  return {
    reference,
    snapshot,
    messages: messages.filter((message) => message.deletion === null),
  };
}

export async function loadVerifiedGlitterCorpus(
  snapshot?: GlitterCorpusSnapshotPin,
): Promise<VerifiedGlitterCorpus> {
  const profile = glitterGuildProfile();
  const guildId = profile.guildId;
  const store = createArchiveStore(profile);
  return await loadVerifiedGlitterCorpusWithReader({
    guildId,
    ...(snapshot === undefined ? {} : { snapshot }),
    reader: {
      readRequired: async (key) => await readRequiredObject({ store, key }),
      readVerified: async (key, expectedSha256) =>
        await readVerifiedObject({ store, key, expectedSha256 }),
    },
  });
}
