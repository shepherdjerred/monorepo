import { createHash } from "node:crypto";
import { z } from "zod/v4";
import {
  CorpusObservationSchema,
  CurrentMessageSchema,
  CurrentMessageV1Schema,
  CurrentMessageV2Schema,
  type CorpusObservation,
  type CurrentMessage,
  type DiscordAttachment,
  type ProjectionSchemaVersion,
} from "./discord-archive-schemas.ts";

export function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

export function compareSnowflakes(left: string, right: string): number {
  return left.length === right.length
    ? left.localeCompare(right)
    : left.length - right.length;
}

function instantMilliseconds(value: string): number {
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds)) {
    throw new TypeError(`invalid ISO timestamp: ${value}`);
  }
  return milliseconds;
}

function rawChecksum(observation: CorpusObservation): string {
  return sha256(JSON.stringify(observation.raw));
}

function stableAttachments(attachments: readonly DiscordAttachment[]): {
  id: string;
  filename: string;
  size: number;
  contentType: string | null;
  height: number | null;
  width: number | null;
  description: string | null;
  ephemeral: boolean;
}[] {
  return attachments.map((attachment) => ({
    id: attachment.id,
    filename: attachment.filename,
    size: attachment.size,
    contentType: attachment.contentType,
    height: attachment.height,
    width: attachment.width,
    description: attachment.description,
    ephemeral: attachment.ephemeral,
  }));
}

type ImmutableMessageVersion = {
  source: CorpusObservation["source"];
  guildId: string | null;
  guildSlug: string;
  channelId: string;
  messageId: string;
  author: {
    id: string;
    bot: boolean;
  };
  content: string;
  timestamp: string;
  editedTimestamp: string | null;
  type: number;
  flags: string;
  tts: boolean;
  attachments: readonly DiscordAttachment[];
  referencedMessageId: string | null;
};

function hasSeedAndDiscordSources(
  left: ImmutableMessageVersion,
  right: ImmutableMessageVersion,
): boolean {
  return (
    (left.source === "seed" && right.source === "discord-rest") ||
    (left.source === "discord-rest" && right.source === "seed")
  );
}

/**
 * Discord message flags that record later events on an existing message, so
 * they change without Discord updating `edited_timestamp`
 * (https://docs.discord.com/developers/resources/message#message-object-message-flags):
 *
 * - CROSSPOSTED (1 << 0): the message was published to following channels.
 * - SUPPRESS_EMBEDS (1 << 2): set and unset after sending by anyone who hides
 *   or restores the embeds.
 * - SOURCE_MESSAGE_DELETED (1 << 3): the source of this crosspost was deleted.
 * - HAS_THREAD (1 << 5): a thread was started from the message.
 *
 * The remaining flags describe how the message was created, so a difference
 * in any other bit at the same version is still a conflict.
 */
const EDIT_FREE_MESSAGE_FLAGS =
  (1n << 0n) | (1n << 2n) | (1n << 3n) | (1n << 5n);

function creationMessageFlags(flags: string): bigint {
  if (!/^\d+$/u.test(flags)) {
    throw new TypeError(`invalid Discord message flags: ${flags}`);
  }
  return BigInt(flags) & ~EDIT_FREE_MESSAGE_FLAGS;
}

function sameInstant(left: string | null, right: string | null): boolean {
  return left === null || right === null
    ? left === right
    : instantMilliseconds(left) === instantMilliseconds(right);
}

/**
 * Names the identity and edit-versioned fields that differ between two
 * observations of the same message version. Discord changes `pinned`, the
 * author profile, signed attachment URLs and the edit-free flag bits without
 * an edit, so those resolve by observation preference instead of appearing
 * here. A deleted account's author rewrite does appear here and is accepted
 * by `isDeletedAuthorRewrite`. Only field names are returned, never values.
 */
function versionFieldDifferences(
  left: ImmutableMessageVersion,
  right: ImmutableMessageVersion,
): string[] {
  const checks: [string, boolean][] = [
    [
      "guildId",
      left.guildId === right.guildId ||
        left.guildId === null ||
        right.guildId === null,
    ],
    ["guildSlug", left.guildSlug === right.guildSlug],
    ["channelId", left.channelId === right.channelId],
    ["messageId", left.messageId === right.messageId],
    ["author.id", left.author.id === right.author.id],
    ["author.bot", left.author.bot === right.author.bot],
    ["content", left.content === right.content],
    ["timestamp", sameInstant(left.timestamp, right.timestamp)],
    [
      "editedTimestamp",
      sameInstant(left.editedTimestamp, right.editedTimestamp),
    ],
    ["type", left.type === right.type],
    [
      "flags",
      creationMessageFlags(left.flags) === creationMessageFlags(right.flags),
    ],
    ["tts", left.tts === right.tts],
    [
      "attachments",
      JSON.stringify(stableAttachments(left.attachments)) ===
        JSON.stringify(stableAttachments(right.attachments)),
    ],
    [
      "referencedMessageId",
      left.referencedMessageId === right.referencedMessageId,
    ],
  ];
  return checks.filter(([, equal]) => !equal).map(([field]) => field);
}

/**
 * Discord's shared "Deleted User" placeholder account. When a user or bot
 * account is deleted, Discord's REST API rewrites the author of every message
 * that account sent to this ID (username "Deleted User", discriminator
 * "0000", no bot flag) without updating `edited_timestamp`. Content,
 * timestamps, type, flags, webhook and application stay as they were, so the
 * rewrite is an edit-free change to `author.id` and `author.bot` only.
 */
const DISCORD_DELETED_USER_ID = "456226577798135808";

/**
 * Accepts the deleted-account author rewrite: the author fields are the only
 * difference, exactly one side carries the non-bot placeholder, and that side
 * is the strictly later observation. A real author replacing the placeholder,
 * or one real author replacing another, is still a conflict.
 */
function isDeletedAuthorRewrite(
  left: ImmutableMessageVersion,
  right: ImmutableMessageVersion,
  leftObservedAfterRight: number,
  differences: readonly string[],
): boolean {
  if (
    !differences.includes("author.id") ||
    !differences.every(
      (field) => field === "author.id" || field === "author.bot",
    )
  ) {
    return false;
  }
  // `author.id` differs, so at most one side carries the placeholder.
  const placeholderIsLeft = left.author.id === DISCORD_DELETED_USER_ID;
  const placeholder = placeholderIsLeft ? left : right;
  if (
    placeholder.author.id !== DISCORD_DELETED_USER_ID ||
    placeholder.author.bot
  ) {
    return false;
  }
  return placeholderIsLeft
    ? leftObservedAfterRight > 0
    : leftObservedAfterRight < 0;
}

type SameVersionResolution = "equivalent" | "seed-content-drift";

/**
 * Classifies two observations of the same message version. Content drift
 * between a trusted seed row and Discord is the only tolerated content
 * difference, and a later observation may replace a deleted account's author
 * with Discord's placeholder; every other identity or edit-versioned
 * difference throws. `leftObservedAfterRight` is the left side's observed
 * instant minus the right side's, in milliseconds.
 */
function resolveSameVersion(
  left: ImmutableMessageVersion,
  right: ImmutableMessageVersion,
  leftObservedAfterRight: number,
  conflictMessage: string,
): SameVersionResolution {
  const differences = versionFieldDifferences(left, right);
  if (
    differences.length === 0 ||
    isDeletedAuthorRewrite(left, right, leftObservedAfterRight, differences)
  ) {
    return "equivalent";
  }
  if (
    differences.length === 1 &&
    differences[0] === "content" &&
    hasSeedAndDiscordSources(left, right)
  ) {
    return "seed-content-drift";
  }
  throw new Error(
    `${conflictMessage} (differing fields: ${differences.join(", ")})`,
  );
}

function observationPreference(
  candidate: CorpusObservation,
  selected: CorpusObservation,
): number {
  const observedAtComparison =
    instantMilliseconds(candidate.observedAt) -
    instantMilliseconds(selected.observedAt);
  if (observedAtComparison !== 0) {
    return observedAtComparison;
  }
  if (candidate.source !== selected.source) {
    return candidate.source === "discord-rest" ? 1 : -1;
  }
  const sourceKeyComparison = selected.sourceKey.localeCompare(
    candidate.sourceKey,
  );
  return sourceKeyComparison === 0
    ? selectedRawChecksum(selected).localeCompare(
        selectedRawChecksum(candidate),
      )
    : sourceKeyComparison;
}

function selectedRawChecksum(observation: CorpusObservation): string {
  return rawChecksum(observation);
}

function choosePreferredVersion<T extends ImmutableMessageVersion>(
  candidate: T,
  selected: T,
  options: {
    observedAt: (value: T) => string;
    preference: (candidate: T, selected: T) => number;
    conflictMessage: string;
  },
): T {
  const versionComparison =
    instantMilliseconds(candidate.editedTimestamp ?? candidate.timestamp) -
    instantMilliseconds(selected.editedTimestamp ?? selected.timestamp);
  if (versionComparison > 0) return candidate;
  if (versionComparison < 0) return selected;

  const resolution = resolveSameVersion(
    candidate,
    selected,
    instantMilliseconds(options.observedAt(candidate)) -
      instantMilliseconds(options.observedAt(selected)),
    options.conflictMessage,
  );
  if (resolution === "seed-content-drift") {
    return candidate.source === "discord-rest" ? candidate : selected;
  }
  return options.preference(candidate, selected) > 0 ? candidate : selected;
}

export function selectCurrentObservation(
  observations: readonly CorpusObservation[],
): CorpusObservation {
  if (observations.length === 0) {
    throw new Error("cannot select a current message from zero observations");
  }

  const parsed = observations.map((observation) =>
    CorpusObservationSchema.parse(observation),
  );
  const first = parsed[0];
  if (first === undefined) {
    throw new Error("parsed observation set unexpectedly became empty");
  }

  let selected = first;
  for (const candidate of parsed.slice(1)) {
    if (
      candidate.messageId !== first.messageId ||
      candidate.channelId !== first.channelId ||
      candidate.guildSlug !== first.guildSlug
    ) {
      throw new Error(
        `observation identity conflict for message ${first.messageId}`,
      );
    }
    selected = choosePreferredVersion(candidate, selected, {
      observedAt: (observation) => observation.observedAt,
      preference: observationPreference,
      conflictMessage: `conflicting payloads for message ${first.messageId} at version ${candidate.editedTimestamp ?? candidate.timestamp}`,
    });
  }

  return selected;
}

export function toCurrentMessage(
  observation: CorpusObservation,
): CurrentMessage {
  return CurrentMessageSchema.parse({
    schemaVersion: 2,
    source: observation.source,
    selectedObservationKey: observation.sourceKey,
    selectedObservedAt: observation.observedAt,
    guildId: observation.guildId,
    guildSlug: observation.guildSlug,
    channelId: observation.channelId,
    messageId: observation.messageId,
    author: observation.author,
    content: observation.content,
    timestamp: observation.timestamp,
    editedTimestamp: observation.editedTimestamp,
    type: observation.type,
    flags: observation.flags,
    pinned: observation.pinned,
    tts: observation.tts,
    attachments: observation.attachments,
    referencedMessageId: observation.referencedMessageId,
    rawSha256: rawChecksum(observation),
    deletion: null,
  });
}

export function buildCurrentProjection(
  observations: readonly CorpusObservation[],
): CurrentMessage[] {
  const grouped = new Map<string, CorpusObservation[]>();
  for (const input of observations) {
    const observation = CorpusObservationSchema.parse(input);
    const existing = grouped.get(observation.messageId);
    if (existing === undefined) {
      grouped.set(observation.messageId, [observation]);
    } else {
      existing.push(observation);
    }
  }

  return [...grouped.values()]
    .map((group) => toCurrentMessage(selectCurrentObservation(group)))
    .toSorted((left, right) =>
      compareSnowflakes(left.messageId, right.messageId),
    );
}

function serializeMessage(
  message: CurrentMessage,
  schemaVersion: ProjectionSchemaVersion,
): string {
  if (schemaVersion === 2) {
    return JSON.stringify(CurrentMessageV2Schema.parse(message));
  }
  const { deletion, ...rest } = message;
  if (deletion !== null) {
    throw new Error(
      `message ${message.messageId} is deleted and cannot be written to a v1 projection`,
    );
  }
  return JSON.stringify(
    CurrentMessageV1Schema.parse({ ...rest, schemaVersion: 1 }),
  );
}

/**
 * Serializes a projection as NDJSON rows of the given schema version. Stored
 * v1 projections stay byte-identical, so their checksums keep verifying; new
 * projections are written as v2.
 */
export function serializeProjection(
  projection: readonly CurrentMessage[],
  schemaVersion: ProjectionSchemaVersion,
): string {
  const parsed = projection
    .map((message) => CurrentMessageSchema.parse(message))
    .toSorted((left, right) =>
      compareSnowflakes(left.messageId, right.messageId),
    );
  return `${parsed.map((message) => serializeMessage(message, schemaVersion)).join("\n")}\n`;
}

export function projectionChecksum(
  projection: readonly CurrentMessage[],
  schemaVersion: ProjectionSchemaVersion,
): string {
  return sha256(serializeProjection(projection, schemaVersion));
}

const RowVersionSchema = z.looseObject({ schemaVersion: z.number() });

/**
 * Parses stored projection NDJSON. Every row must carry the schema version the
 * owning state manifest declares; v1 rows are mapped to `deletion: null`.
 */
export function parseProjectionNdjson(
  bytes: Uint8Array,
  schemaVersion: ProjectionSchemaVersion,
): CurrentMessage[] {
  return new TextDecoder()
    .decode(bytes)
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const row: unknown = JSON.parse(line);
      const { schemaVersion: rowVersion } = RowVersionSchema.parse(row);
      if (rowVersion !== schemaVersion) {
        throw new Error(
          `projection row has schema version ${String(rowVersion)}, expected ${String(schemaVersion)}`,
        );
      }
      return CurrentMessageSchema.parse(row);
    });
}

function currentMessagePreference(
  candidate: CurrentMessage,
  selected: CurrentMessage,
): number {
  const observedAtComparison =
    instantMilliseconds(candidate.selectedObservedAt) -
    instantMilliseconds(selected.selectedObservedAt);
  if (observedAtComparison !== 0) {
    return observedAtComparison;
  }
  if (candidate.source !== selected.source) {
    return candidate.source === "discord-rest" ? 1 : -1;
  }
  const sourceKeyComparison = selected.selectedObservationKey.localeCompare(
    candidate.selectedObservationKey,
  );
  return sourceKeyComparison === 0
    ? selected.rawSha256.localeCompare(candidate.rawSha256)
    : sourceKeyComparison;
}

export function mergeCurrentProjection(
  existingInput: readonly CurrentMessage[],
  observations: readonly CorpusObservation[],
): CurrentMessage[] {
  const byId = new Map<string, CurrentMessage>();
  for (const input of existingInput) {
    const message = CurrentMessageSchema.parse(input);
    if (byId.has(message.messageId)) {
      throw new Error(
        `existing projection contains duplicate message ${message.messageId}`,
      );
    }
    byId.set(message.messageId, message);
  }

  const discordObservedIds = new Set(
    observations
      .filter((observation) => observation.source === "discord-rest")
      .map((observation) => observation.messageId),
  );
  for (const message of buildCurrentProjection(observations)) {
    const existing = byId.get(message.messageId);
    if (existing === undefined) {
      byId.set(message.messageId, message);
      continue;
    }
    if (
      existing.channelId !== message.channelId ||
      existing.guildSlug !== message.guildSlug
    ) {
      throw new Error(
        `projection identity conflict for message ${message.messageId}`,
      );
    }
    if (
      existing.deletion !== null &&
      discordObservedIds.has(message.messageId)
    ) {
      // Discord does not restore deleted messages. A tombstoned message that
      // Discord returns again means the tombstone or the traversal is wrong,
      // so fail rather than silently clear it.
      throw new Error(
        `message ${message.messageId} was marked deleted in ${existing.deletion.detectedInSnapshotId} but Discord returned it again`,
      );
    }
    byId.set(message.messageId, {
      ...choosePreferredVersion(message, existing, {
        observedAt: (entry) => entry.selectedObservedAt,
        preference: currentMessagePreference,
        conflictMessage: `projection has conflicting payloads for message ${message.messageId} at ${message.editedTimestamp ?? message.timestamp}`,
      }),
      // Tombstones are sticky: a later (seed) observation of the same message
      // refreshes the payload but never clears the deletion mark.
      deletion: existing.deletion,
    });
  }

  return [...byId.values()].toSorted((left, right) =>
    compareSnowflakes(left.messageId, right.messageId),
  );
}
