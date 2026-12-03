import { type FileHandle, open } from "node:fs/promises";
import {
  LeaguePuuidSchema,
  type LeaguePuuid,
} from "@scout-for-lol/domain/identity/league-account.ts";
import { z } from "zod";

const FILE_HEADER_BYTES = 15;
/**
 * A chunk header: its id (u32), the id it is followed by (u32), its kind
 * (u8, 1 to 4), and its uncompressed and compressed sizes (u32 each).
 */
const CHUNK_HEADER_BYTES = 17;
/**
 * From patch 16.21 a one-byte tag sits between each chunk header and its body.
 * Every replay seen carries 4 there, compressed or not.
 */
const CHUNK_TAG = 4;
const FIRST_TAGGED_PATCH = [16, 21] as const;
const REPLAY_SIGNATURE_BYTES = 256;
const MAX_METADATA_BYTES = 4 * 1024 * 1024;
const MAX_CHUNKS = 4096;
const MAX_CHUNK_BYTES = 64 * 1024 * 1024;
const MAX_DURATION_DRIFT_MS = 5000;
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const VersionSchema = z.string().regex(/^\d{1,2}\.\d{1,2}\.\d{1,8}\.\d{1,8}$/);
/**
 * Whether two four-part game versions name the same build. Compared part by
 * part as numbers: a replay header zero-pads the revision ("16.19.823.0722")
 * where the match and the League client state it bare ("16.19.823.722").
 * Any part that isn't a number makes the versions unequal.
 */
export function sameGameBuild(left: string, right: string): boolean {
  const leftParts = left.split(".");
  const rightParts = right.split(".");
  return (
    leftParts.length === rightParts.length &&
    leftParts.every((part, index) => {
      const other = rightParts[index];
      return (
        other !== undefined &&
        /^\d+$/.test(part) &&
        /^\d+$/.test(other) &&
        Number(part) === Number(other)
      );
    })
  );
}

const ReplayIntegerSchema = z
  .string()
  .regex(/^\d+$/)
  .transform(Number)
  .pipe(z.number().int().nonnegative());
const ReplayMetadataSchema = z.looseObject({
  gameLength: z
    .number()
    .int()
    .positive()
    .max(24 * 60 * 60 * 1000),
  lastGameChunkId: z.number().int().nonnegative().max(MAX_CHUNKS),
  lastKeyFrameId: z.number().int().nonnegative().max(MAX_CHUNKS),
  statsJson: z.string().min(2).max(MAX_METADATA_BYTES),
});
const ReplayParticipantSchema = z.looseObject({
  PUUID: LeaguePuuidSchema,
  TEAM: ReplayIntegerSchema,
  CHAMPIONS_KILLED: ReplayIntegerSchema,
  NUM_DEATHS: ReplayIntegerSchema,
  ASSISTS: ReplayIntegerSchema,
  GOLD_EARNED: ReplayIntegerSchema,
  GOLD_SPENT: ReplayIntegerSchema,
  TOTAL_DAMAGE_DEALT_TO_CHAMPIONS: ReplayIntegerSchema,
  MINIONS_KILLED: ReplayIntegerSchema,
  VISION_SCORE: ReplayIntegerSchema,
  WARD_PLACED: ReplayIntegerSchema,
  WARD_KILLED: ReplayIntegerSchema,
  LEVEL: ReplayIntegerSchema,
  // A player who left is "LeaverFail"; a remake replay carries one.
  WIN: z.enum(["Win", "Fail", "LeaverFail"]),
  ITEM0: ReplayIntegerSchema,
  ITEM1: ReplayIntegerSchema,
  ITEM2: ReplayIntegerSchema,
  ITEM3: ReplayIntegerSchema,
  ITEM4: ReplayIntegerSchema,
  ITEM5: ReplayIntegerSchema,
  ITEM6: ReplayIntegerSchema,
});
const ReplayParticipantsSchema = z
  .array(ReplayParticipantSchema)
  .min(1)
  .max(20);
const MAX_PARTICIPANT_DIAGNOSTIC_ISSUES = 8;

type ReplayParticipantIssue = {
  readonly field: string;
  readonly code: z.core.$ZodIssue["code"];
};

type ReplayParticipantDiagnostic =
  | { readonly stage: "stats-json" }
  | {
      readonly stage: "participant-schema";
      readonly issues: readonly ReplayParticipantIssue[];
    };

export type ReplayParticipantFingerprint = {
  readonly puuid: LeaguePuuid;
  readonly teamId: number;
  readonly kills: number;
  readonly deaths: number;
  readonly assists: number;
  readonly goldEarned: number;
  readonly goldSpent: number;
  readonly totalDamageDealtToChampions: number;
  readonly totalMinionsKilled: number;
  readonly visionScore: number;
  readonly wardsPlaced: number;
  readonly wardsKilled: number;
  readonly championLevel: number;
  readonly win: "Win" | "Fail";
  readonly items: readonly [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
};

export class ReplayContainerError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403,
    readonly participantDiagnostic?: ReplayParticipantDiagnostic,
  ) {
    super(message);
  }
}

export type ReplayProvenance = {
  readonly localPuuid: string;
  readonly leaguePatch: string | null;
  readonly gameDurationSeconds: number;
  readonly participant: ReplayParticipantFingerprint;
};

function replayParticipantFingerprint(
  participant: z.infer<typeof ReplayParticipantSchema>,
): ReplayParticipantFingerprint {
  return {
    puuid: participant.PUUID,
    teamId: participant.TEAM,
    kills: participant.CHAMPIONS_KILLED,
    deaths: participant.NUM_DEATHS,
    assists: participant.ASSISTS,
    goldEarned: participant.GOLD_EARNED,
    goldSpent: participant.GOLD_SPENT,
    totalDamageDealtToChampions: participant.TOTAL_DAMAGE_DEALT_TO_CHAMPIONS,
    totalMinionsKilled: participant.MINIONS_KILLED,
    visionScore: participant.VISION_SCORE,
    wardsPlaced: participant.WARD_PLACED,
    wardsKilled: participant.WARD_KILLED,
    championLevel: participant.LEVEL,
    // The match evidence says only whether the team won.
    win: participant.WIN === "Win" ? "Win" : "Fail",
    items: [
      participant.ITEM0,
      participant.ITEM1,
      participant.ITEM2,
      participant.ITEM3,
      participant.ITEM4,
      participant.ITEM5,
      participant.ITEM6,
    ],
  };
}

async function readExactly(
  file: FileHandle,
  length: number,
  position: number,
): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  const result = await file.read(buffer, 0, length, position);
  if (result.bytesRead !== length) {
    throw new ReplayContainerError("Replay container is truncated", 400);
  }
  return buffer;
}

function parseJson(
  input: string,
  message: string,
  participantDiagnostic?: ReplayParticipantDiagnostic,
): unknown {
  try {
    return JSON.parse(input);
  } catch {
    throw new ReplayContainerError(message, 400, participantDiagnostic);
  }
}

function parseReplayParticipants(statsJson: string) {
  const message = "Replay participant metadata is invalid";
  const participants = ReplayParticipantsSchema.safeParse(
    parseJson(statsJson, message, { stage: "stats-json" }),
  );
  if (participants.success) return participants.data;

  // Zod issues can contain supplied values. Retain schema keys and codes only.
  const issues = new Map<string, ReplayParticipantIssue>();
  for (const { path, code } of participants.error.issues) {
    const key = path[1];
    const field =
      typeof key === "string" &&
      Object.hasOwn(ReplayParticipantSchema.shape, key)
        ? key
        : "participants";
    issues.set(`${field}:${code}`, { field, code });
    if (issues.size >= MAX_PARTICIPANT_DIAGNOSTIC_ISSUES) break;
  }
  throw new ReplayContainerError(message, 400, {
    stage: "participant-schema",
    issues: [...issues.values()],
  });
}

/** Whether a replay of this game version tags each chunk body. */
export function chunksAreTagged(version: string): boolean {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  const [taggedMajor, taggedMinor] = FIRST_TAGGED_PATCH;
  return major > taggedMajor || (major === taggedMajor && minor >= taggedMinor);
}

type ChunkTable = {
  readonly start: number;
  readonly end: number;
  readonly expectedCount: number;
  /** Whether a one-byte tag sits between each header and its body. */
  readonly tagged: boolean;
};

/** Check one chunk at `cursor` and return where the next one starts. */
async function validateChunk(
  file: FileHandle,
  cursor: number,
  table: ChunkTable,
): Promise<number> {
  if (cursor + CHUNK_HEADER_BYTES > table.end) {
    throw new ReplayContainerError("Replay chunk table is invalid", 400);
  }
  const header = await readExactly(file, CHUNK_HEADER_BYTES, cursor);
  const kind = header.readUInt8(8);
  const uncompressedBytes = header.readUInt32LE(9);
  const compressedBytes = header.readUInt32LE(13);
  const bodyBytes = compressedBytes === 0 ? uncompressedBytes : compressedBytes;
  const bodyStart = cursor + CHUNK_HEADER_BYTES + (table.tagged ? 1 : 0);
  if (
    bodyBytes === 0 ||
    bodyBytes > MAX_CHUNK_BYTES ||
    kind < 1 ||
    kind > 4 ||
    bodyStart + bodyBytes > table.end
  ) {
    throw new ReplayContainerError("Replay chunk table is invalid", 400);
  }
  if (table.tagged) {
    const tag = await readExactly(file, 1, cursor + CHUNK_HEADER_BYTES);
    if (tag[0] !== CHUNK_TAG) {
      throw new ReplayContainerError("Replay chunk table is invalid", 400);
    }
  }
  if (compressedBytes > 0) {
    const magic = await readExactly(file, ZSTD_MAGIC.byteLength, bodyStart);
    if (!magic.equals(ZSTD_MAGIC)) {
      throw new ReplayContainerError(
        "Replay chunk compression is invalid",
        400,
      );
    }
  }
  return bodyStart + bodyBytes;
}

async function validateChunks(
  file: FileHandle,
  table: ChunkTable,
): Promise<void> {
  let cursor = table.start;
  let chunkCount = 0;
  while (cursor < table.end) {
    if (chunkCount >= MAX_CHUNKS) {
      throw new ReplayContainerError("Replay chunk table is invalid", 400);
    }
    cursor = await validateChunk(file, cursor, table);
    chunkCount += 1;
  }
  if (cursor !== table.end || chunkCount !== table.expectedCount) {
    throw new ReplayContainerError("Replay chunk count is invalid", 400);
  }
}

/**
 * Find the uploader among the replay's participants and require their stats to
 * match the evidence exactly. The replay names them by League-client UUID, so
 * the participant is compared under the provenance PUUID.
 */
function requireObservedParticipant(
  participants: readonly z.infer<typeof ReplayParticipantSchema>[],
  provenance: ReplayProvenance,
  observerIds: ReadonlySet<string>,
): void {
  const observer = participants.find((participant) =>
    observerIds.has(participant.PUUID),
  );
  if (observer === undefined) {
    throw new ReplayContainerError(
      "Replay does not contain the device player's observed identity",
      403,
    );
  }
  if (
    JSON.stringify({
      ...replayParticipantFingerprint(observer),
      puuid: provenance.localPuuid,
    }) !== JSON.stringify(provenance.participant)
  ) {
    throw new ReplayContainerError(
      "Replay participant does not match the observed match",
      403,
    );
  }
}

/**
 * Validate the ROFL container and bind its embedded player identity to evidence.
 *
 * A replay names players by League-client UUID while provenance is in Riot
 * PUUIDs, so `observerIds` is every identity that denotes the uploader: their
 * PUUID and any UUID aliased to it. The matched participant is then compared
 * under the PUUID, so the fingerprint check stays exactly as strict.
 */
export async function validateReplayContainer(
  path: string,
  bytes: number,
  provenance: ReplayProvenance,
  observerIds: ReadonlySet<string> = new Set([provenance.localPuuid]),
): Promise<void> {
  const file = await open(path, "r");
  try {
    if (bytes < FILE_HEADER_BYTES + REPLAY_SIGNATURE_BYTES + 4) {
      throw new ReplayContainerError("Replay container is too short", 400);
    }
    const header = await readExactly(file, FILE_HEADER_BYTES, 0);
    const versionLength = header[14];
    if (
      versionLength === undefined ||
      versionLength === 0 ||
      versionLength > 64 ||
      header.subarray(0, 4).toString("ascii") !== "RIOT" ||
      header.readUInt16LE(4) !== 2
    ) {
      throw new ReplayContainerError("Replay header is invalid", 400);
    }
    const versionBytes = await readExactly(
      file,
      versionLength,
      FILE_HEADER_BYTES,
    );
    const version = VersionSchema.safeParse(versionBytes.toString("ascii"));
    if (!version.success) {
      throw new ReplayContainerError("Replay version is invalid", 400);
    }
    if (
      provenance.leaguePatch !== null &&
      !sameGameBuild(version.data, provenance.leaguePatch)
    ) {
      throw new ReplayContainerError(
        "Replay patch does not match the observed match",
        403,
      );
    }

    const metadataLengthBytes = await readExactly(file, 4, bytes - 4);
    const metadataLength = metadataLengthBytes.readUInt32LE(0);
    const headerEnd = FILE_HEADER_BYTES + versionLength;
    const metadataStart = bytes - 4 - metadataLength;
    const signatureStart = metadataStart - REPLAY_SIGNATURE_BYTES;
    if (
      metadataLength === 0 ||
      metadataLength > MAX_METADATA_BYTES ||
      signatureStart <= headerEnd
    ) {
      throw new ReplayContainerError(
        "Replay metadata boundary is invalid",
        400,
      );
    }
    const metadataBytes = await readExactly(
      file,
      metadataLength,
      metadataStart,
    );
    const metadata = ReplayMetadataSchema.safeParse(
      parseJson(metadataBytes.toString("utf8"), "Replay metadata is invalid"),
    );
    if (!metadata.success) {
      throw new ReplayContainerError("Replay metadata is invalid", 400);
    }
    if (
      Math.abs(
        metadata.data.gameLength - provenance.gameDurationSeconds * 1000,
      ) > MAX_DURATION_DRIFT_MS
    ) {
      throw new ReplayContainerError(
        "Replay duration does not match the observed match",
        403,
      );
    }
    const participants = parseReplayParticipants(metadata.data.statsJson);
    requireObservedParticipant(participants, provenance, observerIds);

    const expectedChunks =
      metadata.data.lastGameChunkId + metadata.data.lastKeyFrameId;
    if (expectedChunks <= 0 || expectedChunks > MAX_CHUNKS) {
      throw new ReplayContainerError("Replay chunk count is invalid", 400);
    }
    await validateChunks(file, {
      start: headerEnd,
      end: signatureStart,
      expectedCount: expectedChunks,
      tagged: chunksAreTagged(version.data),
    });
  } finally {
    await file.close();
  }
}
