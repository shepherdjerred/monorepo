/**
 * Pure planning layer for a bounded, event-only PostHog catch-up.
 *
 * A source adapter reads a completed snapshot. This module only classifies
 * records and does not modify events or identities.
 */
import type { NormalizedEvent } from "#domain/normalize.ts";

export type CatchupCursor = {
  /** PostHog export insertion time, not the client-reported event time. */
  readonly timestamp: string;
  readonly uuid: string;
};
export type CatchupRow = CatchupCursor & {
  readonly occurredTimestamp: string;
  readonly event: NormalizedEvent;
};
export type CatchupRange = { readonly start: string; readonly end: string };
export type CatchupSource = {
  /** Identifies a completed immutable source snapshot, never a live moving query. */
  readonly snapshotId: string;
  /** Must query [start,end), order by (timestamp, toString(uuid)), and use the same cursor predicate. */
  readonly page: (
    range: CatchupRange,
    cursor: CatchupCursor | null,
  ) => Promise<readonly CatchupRow[]>;
};
export type CatchupTarget = {
  /** Include exact keys AND every same-site/time/event/distinct-id alternate-key candidate. */
  readonly candidates: (
    events: readonly NormalizedEvent[],
  ) => Promise<readonly (readonly NormalizedEvent[])[]>;
};
export type CatchupDecision = {
  readonly uuid: string;
  readonly event: NormalizedEvent;
  readonly status: "exact" | "missing" | "conflict" | "ambiguous";
};
export type CatchupPlan = {
  readonly snapshotId: string;
  readonly range: CatchupRange;
  readonly decisions: readonly CatchupDecision[];
};

// PostgreSQL and PostHog retain microseconds; Date alone loses the cursor tail.
const UTC = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?Z$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const MAX_PAGE_SIZE = 2000;

export function catchupTimestampMicros(value: string): bigint {
  const match = UTC.exec(value);
  if (match === null) throw new Error("invalid UTC timestamp");
  const seconds = match[1];
  if (seconds === undefined) throw new Error("invalid UTC timestamp");
  const date = new Date(`${seconds}.000Z`);
  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 19) !== seconds
  ) {
    throw new Error("invalid UTC timestamp");
  }
  const fraction = (match[2] ?? "").padEnd(6, "0");
  return BigInt(date.getTime()) * 1000n + BigInt(fraction || "0");
}

function compareCursor(a: CatchupCursor, b: CatchupCursor): number {
  const left = catchupTimestampMicros(a.timestamp);
  const right = catchupTimestampMicros(b.timestamp);
  return left < right
    ? -1
    : left > right
      ? 1
      : a.uuid < b.uuid
        ? -1
        : a.uuid > b.uuid
          ? 1
          : 0;
}

function key(event: NormalizedEvent): string {
  if (event.insertId === null || event.insertId.trim().length === 0)
    throw new Error("missing insert id");
  if (event.siteKey.trim().length === 0) throw new Error("missing site key");
  if (!Number.isFinite(event.occurredAt.getTime()))
    throw new TypeError("invalid event timestamp");
  return JSON.stringify([
    event.occurredAt.toISOString(),
    event.siteKey,
    event.insertId,
  ]);
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonical(item));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b, "en"))
        .map(([k, v]) => [k, canonical(v)]),
    );
  }
  return value;
}

/** Only fields with stable meaning in both source and target; derived geo/UA can differ. */
function projection(event: NormalizedEvent): string {
  return JSON.stringify(
    canonical({
      event: event.event,
      distinctId: event.distinctId,
      sessionId: event.sessionId,
      stage: event.stage,
      host: event.host,
      pathname: event.pathname,
      referrerDomain: event.referrerDomain,
      utmSource: event.utmSource,
      utmMedium: event.utmMedium,
      utmCampaign: event.utmCampaign,
      utmContent: event.utmContent,
      guildId: event.guildId,
      lcpMs: event.lcpMs,
      inpMs: event.inpMs,
      cls: event.cls,
      fcpMs: event.fcpMs,
      dwellMs: event.dwellMs,
      maxScrollPct: event.maxScrollPct,
      properties: event.properties,
    }),
  );
}

function isAlternate(
  source: NormalizedEvent,
  candidate: NormalizedEvent,
): boolean {
  return (
    source.siteKey === candidate.siteKey &&
    source.occurredAt.getTime() === candidate.occurredAt.getTime() &&
    source.event === candidate.event &&
    source.distinctId === candidate.distinctId
  );
}

export function classifyCatchupCandidate(
  source: NormalizedEvent,
  candidates: readonly NormalizedEvent[],
): CatchupDecision["status"] {
  const sourceKey = key(source);
  const exact = candidates.filter(
    (candidate) => candidate.insertId !== null && key(candidate) === sourceKey,
  );
  const alternate = candidates.some(
    (candidate) =>
      isAlternate(source, candidate) &&
      (candidate.insertId === null || key(candidate) !== sourceKey),
  );
  if (alternate || exact.length > 1) return "ambiguous";
  const existing = exact[0];
  if (existing === undefined) return "missing";
  return projection(existing) === projection(source) ? "exact" : "conflict";
}

type SourceValidation = {
  readonly start: bigint;
  readonly end: bigint;
  readonly cursor: CatchupCursor | null;
  readonly seenUuids: Set<string>;
  readonly seenKeys: Set<string>;
  readonly seenSignatures: Set<string>;
};

function validateSourceRow(row: CatchupRow, state: SourceValidation): void {
  const timestamp = catchupTimestampMicros(row.timestamp);
  if (
    !UUID.test(row.uuid) ||
    timestamp < state.start ||
    timestamp >= state.end ||
    (state.cursor !== null && compareCursor(row, state.cursor) <= 0)
  )
    throw new Error("invalid or non-advancing source cursor");
  if (state.seenUuids.has(row.uuid)) throw new Error("duplicate source uuid");
  const eventKey = key(row.event);
  if (state.seenKeys.has(eventKey))
    throw new Error("duplicate source event key");
  const signature = JSON.stringify([
    row.event.occurredAt.toISOString(),
    row.event.siteKey,
    row.event.event,
    row.event.distinctId,
  ]);
  if (state.seenSignatures.has(signature))
    throw new Error("ambiguous source event signature");
  // Export bounds use ingestion time. An event can have occurred before the
  // window, so compare normalization to its own client timestamp.
  const occurred = catchupTimestampMicros(row.occurredTimestamp);
  if (
    occurred < 0n ||
    BigInt(row.event.occurredAt.getTime()) !== occurred / 1000n
  )
    throw new Error("event timestamp differs from source");
  state.seenUuids.add(row.uuid);
  state.seenKeys.add(eventKey);
  state.seenSignatures.add(signature);
}

/** Full preflight performs target reads but never writes or applies identity actions. */
export async function planPosthogCatchup(options: {
  readonly range: CatchupRange;
  readonly source: CatchupSource;
  readonly target: Pick<CatchupTarget, "candidates">;
}): Promise<CatchupPlan> {
  const start = catchupTimestampMicros(options.range.start);
  const end = catchupTimestampMicros(options.range.end);
  if (
    start < 0n ||
    start >= end ||
    options.source.snapshotId.trim().length === 0
  )
    throw new Error("invalid catch-up snapshot or range");
  const decisions: CatchupDecision[] = [];
  const seenUuids = new Set<string>();
  const seenKeys = new Set<string>();
  const seenSignatures = new Set<string>();
  let cursor: CatchupCursor | null = null;
  for (;;) {
    const rows = await options.source.page(options.range, cursor);
    if (rows.length > MAX_PAGE_SIZE)
      throw new Error("source page exceeds limit");
    if (rows.length === 0) break;
    for (const row of rows) {
      validateSourceRow(row, {
        start,
        end,
        cursor,
        seenUuids,
        seenKeys,
        seenSignatures,
      });
      cursor = { timestamp: row.timestamp, uuid: row.uuid };
    }
    const candidateGroups = await options.target.candidates(
      rows.map((row) => row.event),
    );
    if (candidateGroups.length !== rows.length)
      throw new Error("target returned invalid candidate groups");
    for (const [index, row] of rows.entries()) {
      const candidates = candidateGroups[index];
      if (candidates === undefined)
        throw new Error("target returned invalid candidate groups");
      decisions.push({
        uuid: row.uuid,
        event: row.event,
        status: classifyCatchupCandidate(row.event, candidates),
      });
    }
  }
  return {
    snapshotId: options.source.snapshotId,
    range: options.range,
    decisions,
  };
}
