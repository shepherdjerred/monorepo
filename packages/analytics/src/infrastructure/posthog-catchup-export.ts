import { createHash } from "node:crypto";
import { z } from "zod";
import { normalizePostHogEvent } from "#domain/normalize.ts";
import type { ResolvedSitesCatalog } from "#domain/sites-config.ts";
import {
  catchupTimestampMicros,
  type CatchupCursor,
  type CatchupRange,
  type CatchupRow,
  type CatchupSource,
} from "./posthog-catchup.ts";

/** Metadata supplied by the authenticated PostHog export-status request. */
export type PosthogExportReceipt = {
  readonly id: string;
  readonly range: CatchupRange;
  readonly status: unknown;
};
const MAX_EXPORT_BYTES = 200 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
export const CompletedExportSchema = z.object({
  status: z.literal("Completed"),
  files: z.array(z.string().regex(UUID)),
  records_completed: z.number().int().nonnegative(),
});

const ObjectSchema = z.record(z.string(), z.unknown());
function object(value: unknown): Record<string, unknown> {
  return ObjectSchema.parse(value);
}

function string(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "")
    throw new Error("invalid exported event field");
  return value;
}

function properties(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      return object(JSON.parse(value));
    } catch {
      throw new Error("invalid exported event properties");
    }
  }
  return object(value);
}

function utc(value: unknown): string {
  const raw = string(value);
  // PostHog exports can spell the UTC separator/offset differently. Preserve
  // every fractional digit; never round-trip the source cursor through Date.
  const match =
    /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(\.\d{1,6})?(?:Z|\+00(?::?00)?)$/u.exec(
      raw,
    );
  if (match?.[1] === undefined || match[2] === undefined)
    throw new Error("invalid exported UTC timestamp");
  const result = `${match[1]}T${match[2]}${match[3] ?? ""}Z`;
  catchupTimestampMicros(result);
  return result;
}

function row(value: unknown, catalog: ResolvedSitesCatalog): CatchupRow {
  const raw = object(value);
  const uuid = string(raw["uuid"]);
  if (!UUID.test(uuid)) throw new Error("invalid exported event uuid");
  const occurredTimestamp = utc(raw["timestamp"]);
  const timestamp = utc(raw["_inserted_at"]);
  const props = properties(raw["properties"]);
  const insertId =
    typeof props["$insert_id"] === "string" && props["$insert_id"].trim() !== ""
      ? props["$insert_id"]
      : typeof props["event_id"] === "string" && props["event_id"].trim() !== ""
        ? props["event_id"]
        : `ph_${uuid}`;
  const normalized = normalizePostHogEvent(
    {
      event: string(raw["event"]),
      distinct_id: string(raw["distinct_id"]),
      timestamp: occurredTimestamp,
      uuid,
      properties: { ...props, $insert_id: insertId },
    },
    { defaultSource: "import", hostToSiteKey: catalog.hostToSiteKey },
  );
  if (normalized.status !== "accepted")
    throw new Error(`exported event rejected: ${normalized.reason}`);
  if (!catalog.siteKeyToHostname.has(normalized.event.siteKey))
    throw new Error("exported event has unknown site");
  return { timestamp, occurredTimestamp, uuid, event: normalized.event };
}

/**
 * Validate completed status and every listed JSONL part. Status must come from
 * an authenticated PostHog request; this function cannot verify its origin or
 * the original export's model, filters, or request bounds. A local digest is an
 * identity for the downloaded bytes, not a server-provided integrity proof.
 */
export function createPosthogExportSource(options: {
  readonly parts: readonly {
    readonly id: string;
    readonly bytes: Uint8Array;
  }[];
  readonly receipt: PosthogExportReceipt;
  readonly catalog: ResolvedSitesCatalog;
}): CatchupSource {
  const { parts, receipt, catalog } = options;
  if (
    parts.reduce((sum, part) => sum + part.bytes.byteLength, 0) >
    MAX_EXPORT_BYTES
  )
    throw new Error("export too large; split into bounded windows");
  const status = CompletedExportSchema.parse(receipt.status);
  const start = catchupTimestampMicros(receipt.range.start);
  const end = catchupTimestampMicros(receipt.range.end);
  const maxRange = 7n * 24n * 60n * 60n * 1_000_000n;
  if (
    !UUID.test(receipt.id) ||
    start < 0n ||
    start >= end ||
    end - start > maxRange
  )
    throw new Error("invalid export receipt");
  const expectedIds = new Set(status.files);
  const providedIds = new Set(parts.map((part) => part.id));
  if (
    expectedIds.size !== status.files.length ||
    providedIds.size !== parts.length ||
    expectedIds.size !== providedIds.size ||
    parts.some((part) => !expectedIds.has(part.id))
  )
    throw new Error("export parts do not match completed status");
  const digest = createHash("sha256");
  const lines = parts.flatMap((part) => {
    digest.update(part.id).update("\0").update(part.bytes);
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(part.bytes);
    } catch {
      throw new Error(
        "invalid export text; use uncompressed or gzip JSONL (brotli is unsupported)",
      );
    }
    return text === "" ? [] : text.replace(/\n$/u, "").split("\n");
  });
  if (lines.length !== status.records_completed)
    throw new Error("export record count mismatch");
  const rows = lines.map((line) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error(
        "malformed export JSONL; use uncompressed or gzip JSONL (brotli is unsupported)",
      );
    }
    const normalized = row(parsed, catalog);
    const timestamp = catchupTimestampMicros(normalized.timestamp);
    if (timestamp < start || timestamp >= end)
      throw new Error("export row outside receipt range");
    return normalized;
  });
  rows.sort((a, b) => {
    const left = catchupTimestampMicros(a.timestamp),
      right = catchupTimestampMicros(b.timestamp);
    return left < right
      ? -1
      : left > right
        ? 1
        : a.uuid < b.uuid
          ? -1
          : a.uuid > b.uuid
            ? 1
            : 0;
  });
  return {
    snapshotId: `${receipt.id}:${digest.digest("hex")}`,
    page: (range: CatchupRange, cursor: CatchupCursor | null) => {
      if (
        range.start !== receipt.range.start ||
        range.end !== receipt.range.end
      )
        throw new Error("requested range differs from receipt");
      const offset =
        cursor === null
          ? 0
          : rows.findIndex(
              (value) =>
                value.timestamp === cursor.timestamp &&
                value.uuid === cursor.uuid,
            ) + 1;
      if (cursor !== null && offset === 0)
        throw new Error("cursor not found in export");
      return Promise.resolve(rows.slice(offset, offset + 2000));
    },
  };
}
