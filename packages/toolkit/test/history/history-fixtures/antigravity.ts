import { mkdir } from "node:fs/promises";
import path from "node:path";
import { writeDatabase } from "./database.ts";

// Minimal protobuf encoder matching the wire format
// packages/toolkit/src/lib/history/antigravity/protobuf.ts decodes.
function encodeVarint(value: number, out: number[]): void {
  let remaining = value;
  while (remaining >= 0x80) {
    out.push((remaining & 0x7f) | 0x80);
    remaining = Math.floor(remaining / 128);
  }
  out.push(remaining);
}

function encodeBytesField(
  fieldNumber: number,
  bytes: readonly number[],
  out: number[],
): void {
  encodeVarint((fieldNumber << 3) | 2, out);
  encodeVarint(bytes.length, out);
  out.push(...bytes);
}

function encodeVarintField(
  fieldNumber: number,
  value: number,
  out: number[],
): void {
  encodeVarint(fieldNumber << 3, out);
  encodeVarint(value, out);
}

// A protobuf well-known Timestamp: field 1 is whole seconds since the Unix
// epoch, matching what decodeTimestamp() in antigravity-usage.ts expects.
function encodeTimestamp(seconds: number): number[] {
  const out: number[] = [];
  encodeVarintField(1, seconds, out);
  return out;
}

function encodeModelUsage(usage: {
  readonly modelId?: number;
  readonly inputTokens: number;
  readonly totalOutputTokens: number;
  readonly cacheReadTokens?: number;
  readonly cacheCreationTokens?: number;
  readonly responseId?: string;
  readonly reasoningTokens?: number;
  readonly visibleOutputTokens?: number;
}): number[] {
  const out: number[] = [];
  if (usage.modelId !== undefined) {
    encodeVarintField(1, usage.modelId, out);
  }
  encodeVarintField(2, usage.inputTokens, out);
  encodeVarintField(3, usage.totalOutputTokens, out);
  if (usage.cacheCreationTokens !== undefined) {
    encodeVarintField(4, usage.cacheCreationTokens, out);
  }
  if (usage.cacheReadTokens !== undefined) {
    encodeVarintField(5, usage.cacheReadTokens, out);
  }
  if (usage.responseId !== undefined) {
    encodeBytesField(7, [...new TextEncoder().encode(usage.responseId)], out);
  }
  if (usage.reasoningTokens !== undefined) {
    encodeVarintField(9, usage.reasoningTokens, out);
  }
  if (usage.visibleOutputTokens !== undefined) {
    encodeVarintField(10, usage.visibleOutputTokens, out);
  }
  return out;
}

export async function writeAntigravityFixture(
  antigravityRoot: string,
): Promise<void> {
  const conversationsDir = path.join(antigravityRoot, "conversations");
  await mkdir(conversationsDir, { recursive: true });
  const dbFile = path.join(conversationsDir, "antigravity-session-1.db");
  writeDatabase(
    dbFile,
    "CREATE TABLE steps (idx INTEGER, metadata BLOB);",
    (database) => {
      const usage = encodeModelUsage({
        inputTokens: 500,
        totalOutputTokens: 80,
        cacheReadTokens: 200,
      });
      const modelInfo: number[] = [];
      encodeBytesField(
        12,
        [...new TextEncoder().encode("claude-sonnet-5")],
        modelInfo,
      );
      const metadata: number[] = [];
      encodeBytesField(9, usage, metadata);
      encodeBytesField(24, modelInfo, metadata);
      encodeBytesField(8, encodeTimestamp(1_786_406_400), metadata);
      database
        .prepare("INSERT INTO steps VALUES (1, ?)")
        .run(new Uint8Array(metadata));

      // A reasoning-heavy generation: Gemini reports visible output and
      // reasoning as separate additive fields (no `totalOutputTokens`), so
      // this proves billed output includes reasoning rather than dropping it.
      const reasoningUsage = encodeModelUsage({
        inputTokens: 10,
        totalOutputTokens: 0,
        visibleOutputTokens: 30,
        reasoningTokens: 50,
      });
      const reasoningModelInfo: number[] = [];
      encodeBytesField(
        12,
        [...new TextEncoder().encode("claude-sonnet-5")],
        reasoningModelInfo,
      );
      const reasoningMetadata: number[] = [];
      encodeBytesField(9, reasoningUsage, reasoningMetadata);
      encodeBytesField(24, reasoningModelInfo, reasoningMetadata);
      encodeBytesField(8, encodeTimestamp(1_786_406_500), reasoningMetadata);
      database
        .prepare("INSERT INTO steps VALUES (2, ?)")
        .run(new Uint8Array(reasoningMetadata));
    },
  );
}

/**
 * A step with usage but no timestamp field (8) and no trajectory_metadata_blob
 * table to fall back to — proves usage extraction fails the scan rather than
 * manufacturing an event time from the database file's mtime.
 */
export async function writeAntigravityMissingTimestampFixture(
  antigravityRoot: string,
): Promise<void> {
  const conversationsDir = path.join(antigravityRoot, "conversations");
  await mkdir(conversationsDir, { recursive: true });
  const dbFile = path.join(conversationsDir, "antigravity-no-timestamp.db");
  writeDatabase(
    dbFile,
    "CREATE TABLE steps (idx INTEGER, metadata BLOB);",
    (database) => {
      const usage = encodeModelUsage({
        inputTokens: 50,
        totalOutputTokens: 5,
      });
      const modelInfo: number[] = [];
      encodeBytesField(
        12,
        [...new TextEncoder().encode("claude-sonnet-5")],
        modelInfo,
      );
      const metadata: number[] = [];
      encodeBytesField(9, usage, metadata);
      encodeBytesField(24, modelInfo, metadata);
      database
        .prepare("INSERT INTO steps VALUES (1, ?)")
        .run(new Uint8Array(metadata));
    },
  );
}

/**
 * Mirrors real Antigravity databases where one API call is recorded in
 * `gen_metadata.f4`, duplicated in `gen_metadata.f17` (all attempts), and
 * duplicated again in `steps.f9` (which carries the per-step timestamp while
 * `gen_metadata` falls back to `trajectory_metadata_blob`). Also includes a
 * genuine `steps.f28` retry (distinct `response_id`, no own `model_id`) and a
 * step-only call.
 */
export async function writeAntigravityDedupeFixture(
  antigravityRoot: string,
): Promise<void> {
  const conversationsDir = path.join(antigravityRoot, "conversations");
  await mkdir(conversationsDir, { recursive: true });
  const dbFile = path.join(conversationsDir, "antigravity-dedupe-1.db");
  writeDatabase(
    dbFile,
    `CREATE TABLE trajectory_metadata_blob (data BLOB);
     CREATE TABLE gen_metadata (data BLOB);
     CREATE TABLE steps (idx INTEGER, metadata BLOB);`,
    (database) => {
      // Trajectory start timestamp: 2026-12-07T00:00:00Z (1_796_601_600).
      const trajBlob: number[] = [];
      encodeBytesField(2, encodeTimestamp(1_796_601_600), trajBlob);
      database
        .prepare("INSERT INTO trajectory_metadata_blob VALUES (?)")
        .run(new Uint8Array(trajBlob));

      // Call 1: appears in gen_metadata.f4 (explicit text "gemini-4-neon", no own ts),
      // gen_metadata.f17 (exact same response_id), and steps.f9 (numeric modelId 1532 + real ts).
      const call1Usage = encodeModelUsage({
        modelId: 1532,
        inputTokens: 1_000_000,
        totalOutputTokens: 100_000,
        cacheReadTokens: 500_000,
        responseId: "resp-call-1",
      });
      const retryAttemptWrapper: number[] = [];
      encodeBytesField(2, call1Usage, retryAttemptWrapper);
      const chatModel: number[] = [];
      encodeVarintField(3, 1532, chatModel);
      encodeBytesField(4, call1Usage, chatModel);
      encodeBytesField(17, retryAttemptWrapper, chatModel);
      encodeBytesField(
        19,
        [...new TextEncoder().encode("gemini-4-neon")],
        chatModel,
      );
      const genBlob: number[] = [];
      encodeBytesField(1, chatModel, genBlob);
      database
        .prepare("INSERT INTO gen_metadata VALUES (?)")
        .run(new Uint8Array(genBlob));

      // Step 1: same resp-call-1 with explicit timestamp +300s, plus a duplicate f28
      // with resp-call-1 AND a genuine retry f28 with distinct resp-retry-1 (no modelId).
      const genuineRetryUsage = encodeModelUsage({
        inputTokens: 200_000,
        totalOutputTokens: 10_000,
        responseId: "resp-retry-1",
      });
      const genuineRetryWrapper: number[] = [];
      encodeBytesField(2, genuineRetryUsage, genuineRetryWrapper);
      const step1Meta: number[] = [];
      encodeBytesField(8, encodeTimestamp(1_796_601_900), step1Meta);
      encodeBytesField(9, call1Usage, step1Meta);
      encodeBytesField(28, retryAttemptWrapper, step1Meta);
      encodeBytesField(28, genuineRetryWrapper, step1Meta);
      database
        .prepare("INSERT INTO steps VALUES (1, ?)")
        .run(new Uint8Array(step1Meta));

      // Step 2: step-only compaction call (not in gen_metadata), modelId 1525 (gemini-4-hydrogen).
      const step2Usage = encodeModelUsage({
        modelId: 1525,
        inputTokens: 1_000_000,
        totalOutputTokens: 0,
        responseId: "resp-step-only",
      });
      const step2Meta: number[] = [];
      encodeBytesField(8, encodeTimestamp(1_796_602_200), step2Meta);
      encodeBytesField(9, step2Usage, step2Meta);
      database
        .prepare("INSERT INTO steps VALUES (2, ?)")
        .run(new Uint8Array(step2Meta));
    },
  );
}
