import {
  BillingReadingSchema,
  PriorityStateSchema,
  QuotaReadingSchema,
  type BillingReading,
  type BillingSnapshot,
  type BrimCollectorInfo,
  type BrimStoredStatus,
  type MacBookPublication,
  type PriorityDelete,
  type PriorityOrigin,
  type PriorityPut,
  type PriorityState,
  type QuotaReading,
  type QuotaSnapshot,
} from "#shared/contract.ts";

export const COCOA_EPOCH_SECONDS = 978_307_200;
export const COLLECTOR_EXPIRY_SECONDS = 15 * 60;
export const HISTORY_RETENTION_SECONDS = 30 * 24 * 60 * 60;
export const CLOCK_SKEW_SECONDS = 60;

export function cocoaSeconds(date: Date): number {
  return date.getTime() / 1000 - COCOA_EPOCH_SECONDS;
}

export function collectorInfoFrom(
  collectedAt: number | null,
): BrimCollectorInfo {
  return {
    device: "macbook",
    collectedAt,
    expiresAt:
      collectedAt === null ? null : collectedAt + COLLECTOR_EXPIRY_SECONDS,
  };
}

export function readingStatusAt(
  row: { readonly status: BrimStoredStatus; readonly observedAt: number },
  snapshot: { readonly sourceTimestamp: number } | undefined,
  nowCocoaSeconds: number,
): BrimStoredStatus | "not_reporting" {
  if (row.status === "disabled") return row.status;
  if (row.observedAt + COLLECTOR_EXPIRY_SECONDS <= nowCocoaSeconds) {
    return "not_reporting";
  }
  return snapshot !== undefined &&
    row.status === "current" &&
    snapshot.sourceTimestamp + COLLECTOR_EXPIRY_SECONDS <= nowCocoaSeconds
    ? "unavailable"
    : row.status;
}

export function buildQuotaReading(
  row: {
    readonly id: string;
    readonly status: BrimStoredStatus;
    readonly observedAt: number;
  },
  snapshot: QuotaSnapshot | undefined,
  now: Date,
): QuotaReading {
  return QuotaReadingSchema.parse({
    provider: row.id,
    status: readingStatusAt(row, snapshot, cocoaSeconds(now)),
    snapshot,
  });
}

export function buildBillingReading(
  row: {
    readonly id: string;
    readonly status: BrimStoredStatus;
    readonly observedAt: number;
  },
  snapshot: BillingSnapshot | undefined,
  now: Date,
): BillingReading {
  return BillingReadingSchema.parse({
    platform: row.id,
    status: readingStatusAt(row, snapshot, cocoaSeconds(now)),
    snapshot,
  });
}

export function computeRankingSnapshots(
  readings: readonly QuotaReading[],
  now: Date = new Date(),
): QuotaSnapshot[] {
  const at = cocoaSeconds(now);
  return readings.flatMap(({ status, snapshot }) => {
    if (snapshot === undefined || status === "disabled") return [];
    const stale = (reason: string): QuotaSnapshot => ({
      ...snapshot,
      freshness: { stale: { reason } },
    });
    if (status === "not_reporting") return [stale("MacBook hasn’t reported")];
    if (status === "sign_in_required") return [stale("Sign in on MacBook")];
    if (status === "unavailable") return [stale("Provider unavailable")];

    const windows = snapshot.windows.filter(
      ({ resetAt }) =>
        resetAt === null || resetAt === undefined || resetAt > at,
    );
    return [
      windows.some(
        ({ usedPercent }) => usedPercent !== null && usedPercent !== undefined,
      )
        ? { ...snapshot, windows }
        : stale("No current quota window"),
    ];
  });
}

export function computeFreshSnapshots(
  readings: readonly QuotaReading[],
  now: Date = new Date(),
): QuotaSnapshot[] {
  return computeRankingSnapshots(readings, now).filter(
    ({ freshness }) => freshness === undefined || "current" in freshness,
  );
}

/**
 * Returns an error message if any publication timestamp exceeds clock skew,
 * or `null` when timestamps are acceptable.
 */
export function validatePublicationClock(
  publication: MacBookPublication,
  now: Date,
): string | null {
  const latestObservation = publication.collectedAt + CLOCK_SKEW_SECONDS;
  const isFuture = (reading: {
    readonly snapshot?: { readonly sourceTimestamp: number } | undefined;
  }): boolean =>
    reading.snapshot !== undefined &&
    reading.snapshot.sourceTimestamp > latestObservation;

  const ahead =
    publication.collectedAt > cocoaSeconds(now) + CLOCK_SKEW_SECONDS ||
    publication.quotas.some((reading) => isFuture(reading)) ||
    publication.billing.some((reading) => isFuture(reading)) ||
    publication.quotaHistory.some(
      ({ recordedAt }) => recordedAt > latestObservation,
    );
  return ahead ? "Collector timestamps are ahead of the service clock" : null;
}

// ── Herdr Priority Optimistic Concurrency Rules ─────────────────────────────

export type StoredPriorityRecord = {
  readonly coreId: string;
  readonly terminalId: string;
  readonly priority: PriorityState["priority"];
  readonly ended: boolean;
  readonly revision: number;
  readonly updatedAt: Date;
  readonly title: string | null;
  readonly machineName: string | null;
  readonly origin: PriorityOrigin;
};

export function emptyPriorityState(
  coreId: string,
  terminalId: string,
): PriorityState {
  return {
    coreId,
    terminalId,
    priority: null,
    ended: false,
    revision: 0,
    updatedAt: null,
  };
}

export function toPriorityState(record: StoredPriorityRecord): PriorityState {
  return PriorityStateSchema.parse({
    coreId: record.coreId,
    terminalId: record.terminalId,
    priority: record.priority,
    ended: record.ended,
    revision: record.revision,
    updatedAt: record.updatedAt.toISOString(),
    title: record.title ?? undefined,
    machineName: record.machineName ?? undefined,
  });
}

export type PriorityMutationDecision =
  | {
      readonly kind: "noop";
      readonly applied: true;
      readonly state: PriorityState;
    }
  | {
      readonly kind: "conflict";
      readonly applied: false;
      readonly state: PriorityState;
    }
  | {
      readonly kind: "write";
      readonly applied: true;
      readonly state: PriorityState;
      readonly next: StoredPriorityRecord;
    };

export type PriorityTarget = {
  readonly coreId: string;
  readonly terminalId: string;
};

export function evaluatePriorityPut(
  target: PriorityTarget,
  existingRecord: StoredPriorityRecord | null,
  input: PriorityPut,
  now: Date,
): PriorityMutationDecision {
  const existing =
    existingRecord === null
      ? emptyPriorityState(target.coreId, target.terminalId)
      : toPriorityState(existingRecord);
  const title = input.title ?? existing.title;
  const machineName = input.machineName ?? existing.machineName;

  if (
    existingRecord?.origin === "user" &&
    existing.priority === input.priority &&
    existing.title === title &&
    existing.machineName === machineName
  ) {
    return { kind: "noop", applied: true, state: existing };
  }

  if (
    existing.ended ||
    (input.expectedRevision !== undefined &&
      existing.revision !== input.expectedRevision)
  ) {
    return { kind: "conflict", applied: false, state: existing };
  }

  const next: StoredPriorityRecord = {
    coreId: target.coreId,
    terminalId: target.terminalId,
    priority: input.priority,
    ended: false,
    revision: existing.revision + 1,
    updatedAt: now,
    title: title ?? null,
    machineName: machineName ?? null,
    origin: "user",
  };
  return {
    kind: "write",
    applied: true,
    state: toPriorityState(next),
    next,
  };
}

export function evaluatePriorityDelete(
  target: PriorityTarget,
  existingRecord: StoredPriorityRecord | null,
  input: PriorityDelete,
  now: Date,
): PriorityMutationDecision {
  const existing =
    existingRecord === null
      ? emptyPriorityState(target.coreId, target.terminalId)
      : toPriorityState(existingRecord);
  const ended = existing.ended || input.ended === true;

  if (
    existing.revision > 0 &&
    existing.priority === null &&
    existing.ended === ended
  ) {
    return { kind: "noop", applied: true, state: existing };
  }

  if (
    input.expectedRevision !== undefined &&
    existing.revision !== input.expectedRevision
  ) {
    return { kind: "conflict", applied: false, state: existing };
  }

  const next: StoredPriorityRecord = {
    coreId: target.coreId,
    terminalId: target.terminalId,
    priority: null,
    ended,
    revision: existing.revision + 1,
    updatedAt: now,
    title: existing.title ?? null,
    machineName: existing.machineName ?? null,
    origin: "user",
  };
  return {
    kind: "write",
    applied: true,
    state: toPriorityState(next),
    next,
  };
}

export function shouldImportPriority(
  existingOrigin: PriorityOrigin | null,
  source: "macbook" | "other",
): boolean {
  return (
    existingOrigin === null ||
    (existingOrigin === "other" && source === "macbook")
  );
}
