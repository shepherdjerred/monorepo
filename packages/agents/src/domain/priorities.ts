import {
  PriorityStateSchema,
  type PriorityDelete,
  type PriorityOrigin,
  type PriorityPut,
  type PriorityState,
} from "#shared/contract.ts";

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
