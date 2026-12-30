import { z } from "zod";
import { ArtifactsError } from "./errors.ts";

const TimeCursorSchema = z.strictObject({
  t: z.iso.datetime(),
  i: z.uuid(),
});

const SeqCursorSchema = z.strictObject({
  s: z.string().regex(/^[1-9]\d*$/u),
});

export type CursorPage<T> = {
  items: T[];
  nextCursor: string | null;
};

function encodePayload(payload: object): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodePayload(cursor: string): unknown {
  try {
    return JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw new ArtifactsError("BAD_REQUEST", "Invalid cursor");
  }
}

export function encodeTimeCursor(at: Date, id: string): string {
  return encodePayload({ t: at.toISOString(), i: id });
}

export function decodeTimeCursor(cursor: string): { at: Date; id: string } {
  const parsed = TimeCursorSchema.safeParse(decodePayload(cursor));
  if (!parsed.success)
    throw new ArtifactsError("BAD_REQUEST", "Invalid cursor");
  return { at: new Date(parsed.data.t), id: parsed.data.i };
}

export function encodeSeqCursor(seq: bigint | number): string {
  return encodePayload({ s: String(seq) });
}

export function decodeSeqCursor(cursor: string): bigint {
  const parsed = SeqCursorSchema.safeParse(decodePayload(cursor));
  if (!parsed.success)
    throw new ArtifactsError("BAD_REQUEST", "Invalid cursor");
  return BigInt(parsed.data.s);
}

/**
 * Slices a `limit + 1` query result into a page and next cursor.
 * Ordering and tie-breaking are guaranteed by the caller's query.
 */
export function paginateSlice<T>(
  rows: readonly T[],
  limit: number,
  cursorOf: (item: T) => string,
): CursorPage<T> {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : [...rows];
  const last = items.at(-1);
  return {
    items,
    nextCursor: hasMore && last !== undefined ? cursorOf(last) : null,
  };
}

/** Keyset filter for `(lastActivityAt DESC, id DESC)`. */
export function lastActivityCursorWhere(cursor: { at: Date; id: string }) {
  return {
    OR: [
      { lastActivityAt: { lt: cursor.at } },
      { lastActivityAt: cursor.at, id: { lt: cursor.id } },
    ],
  };
}

/** Keyset filter for `(createdAt DESC|ASC, id DESC|ASC)`. */
export function createdAtCursorWhere(
  cursor: { at: Date; id: string },
  direction: "desc" | "asc",
) {
  if (direction === "desc") {
    return {
      OR: [
        { createdAt: { lt: cursor.at } },
        { createdAt: cursor.at, id: { lt: cursor.id } },
      ],
    };
  }
  return {
    OR: [
      { createdAt: { gt: cursor.at } },
      { createdAt: cursor.at, id: { gt: cursor.id } },
    ],
  };
}
