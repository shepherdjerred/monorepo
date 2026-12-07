import type { AgentStatus, SnapshotEventKind } from "#shared/contract.ts";

export type AgentMaterialState = {
  readonly status: AgentStatus;
  readonly terminalState: string | null;
  readonly model: string | null;
  readonly effort: string | null;
  readonly branch: string | null;
  readonly worktree: string | null;
  readonly herdrCoreId: string | null;
  readonly hcTerminal: string | null;
  readonly hcAddress: string | null;
  readonly herdrSpace: string | null;
  readonly herdrSpaceName: string | null;
  readonly herdrTab: string | null;
  readonly herdrTabName: string | null;
  readonly herdrPane: string | null;
};

export type MaterialChangeEntry = {
  readonly before: string | null;
  readonly after: string | null;
};

export type MaterialDiffResult = {
  readonly changed: boolean;
  readonly eventKind: SnapshotEventKind | null;
  readonly changes: Readonly<Record<string, MaterialChangeEntry>>;
};

const WATCHED_FIELDS: readonly (keyof AgentMaterialState)[] = [
  "status",
  "terminalState",
  "model",
  "effort",
  "branch",
  "worktree",
  "herdrCoreId",
  "hcTerminal",
  "hcAddress",
  "herdrSpace",
  "herdrSpaceName",
  "herdrTab",
  "herdrTabName",
  "herdrPane",
];

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** Extracts the watched material fields from scalar columns + metadata JSON. */
export function extractMaterialState(input: {
  readonly status: AgentStatus;
  readonly terminalState: string | null;
  readonly model: string | null;
  readonly effort: string | null;
  readonly herdrCoreId: string | null;
  readonly hcTerminal: string | null;
  readonly hcAddress: string | null;
  readonly herdrSpace: string | null;
  readonly herdrSpaceName: string | null;
  readonly herdrTab: string | null;
  readonly herdrTabName: string | null;
  readonly herdrPane: string | null;
  readonly metadata: Readonly<Record<string, unknown>>;
}): AgentMaterialState {
  return {
    status: input.status,
    terminalState: input.terminalState,
    model: input.model,
    effort: input.effort,
    branch: stringOrNull(input.metadata["branch"]),
    worktree: stringOrNull(input.metadata["worktree"]),
    herdrCoreId: input.herdrCoreId,
    hcTerminal: input.hcTerminal,
    hcAddress: input.hcAddress,
    herdrSpace: input.herdrSpace,
    herdrSpaceName: input.herdrSpaceName,
    herdrTab: input.herdrTab,
    herdrTabName: input.herdrTabName,
    herdrPane: input.herdrPane,
  };
}

/**
 * Compares two material states and classifies whether a durable `AgentSnapshot`
 * should be emitted.
 */
export function detectMaterialChanges(
  previous: AgentMaterialState | null,
  next: AgentMaterialState,
): MaterialDiffResult {
  if (previous === null) {
    return {
      changed: true,
      eventKind: "registered",
      changes: Object.fromEntries(
        WATCHED_FIELDS.filter((field) => next[field] !== null).map((field) => [
          field,
          { before: null, after: next[field] },
        ]),
      ),
    };
  }

  const changes: Record<string, MaterialChangeEntry> = {};
  for (const field of WATCHED_FIELDS) {
    if (previous[field] !== next[field]) {
      changes[field] = { before: previous[field], after: next[field] };
    }
  }

  const changedFields = Object.keys(changes);
  if (changedFields.length === 0) {
    return { changed: false, eventKind: null, changes: {} };
  }

  const statusChanged = "status" in changes;
  const nonStatusChanged = changedFields.some((field) => field !== "status");

  if (statusChanged && next.status === "ended") {
    return { changed: true, eventKind: "ended", changes };
  }
  if (statusChanged && next.status === "stale") {
    return { changed: true, eventKind: "stale", changes };
  }
  if (statusChanged && nonStatusChanged) {
    return { changed: true, eventKind: "state_changed", changes };
  }
  if (statusChanged) {
    return { changed: true, eventKind: "status_changed", changes };
  }
  return { changed: true, eventKind: "metadata_changed", changes };
}

/**
 * Merges incoming agent metadata over existing metadata without erasing
 * previously observed keys when a caller sends a partial heartbeat.
 */
export function mergeAgentMetadata(
  existing: Readonly<Record<string, unknown>>,
  incoming: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...existing };
  for (const [key, value] of Object.entries(incoming)) {
    if (value !== undefined) {
      merged[key] = value;
    }
  }
  return merged;
}
