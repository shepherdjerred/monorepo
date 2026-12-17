import {
  CorpusObservationSchema,
  type CorpusObservation,
} from "#shared/discord-archive/discord-archive-schemas.ts";

/** A minimal REST observation of one message, for Discord Archive tests. */
export function testObservation(input: {
  guildId: string;
  channelId: string;
  messageId: string;
  observedAt: string;
}): CorpusObservation {
  return CorpusObservationSchema.parse({
    schemaVersion: 1,
    source: "discord-rest",
    sourceKey: `raw/${input.channelId}/${input.messageId}`,
    observedAt: input.observedAt,
    guildId: input.guildId,
    guildSlug: "glitter-boys",
    channelId: input.channelId,
    messageId: input.messageId,
    author: {
      id: "2000",
      username: "tester",
      globalName: "Tester",
      discriminator: "0",
      bot: false,
      avatar: null,
    },
    content: `message-${input.messageId}`,
    timestamp: input.observedAt,
    editedTimestamp: null,
    type: 0,
    flags: "0",
    pinned: false,
    tts: false,
    attachments: [],
    referencedMessageId: null,
    raw: { id: input.messageId },
  });
}

/**
 * The fields shared by a fresh (lineage 0) completeness manifest whose
 * backward traversal hit an empty page and whose forward traversal reached
 * `upperBoundMessageId`.
 */
export function freshCompletenessFields(input: {
  guildId: string;
  channelId: string;
  verifiedAt: string;
  upperBoundMessageId: string;
}) {
  const backwardKey = `pages/${input.channelId}/backward`;
  const forwardKey = `pages/${input.channelId}/forward`;
  return {
    guildId: input.guildId,
    channelId: input.channelId,
    verifiedAt: input.verifiedAt,
    lineageDepth: 0,
    seedPrefix: null,
    retainedBaselineManifestKey: null,
    retainedBaselineMessageCount: 0,
    backwardProof: {
      direction: "backward",
      pageManifestKeys: [backwardKey],
      terminalPageManifestKey: backwardKey,
      terminalResponseCount: 0,
      terminalReason: "empty-channel",
      upperBoundMessageId: null,
    },
    forwardProof: {
      direction: "forward",
      pageManifestKeys: [forwardKey],
      terminalPageManifestKey: forwardKey,
      terminalResponseCount: 1,
      terminalReason: "reached-upper-bound",
      upperBoundMessageId: input.upperBoundMessageId,
    },
  } as const;
}
