import { z } from "zod";
import type { RecordedRunEvent, RunSummary } from "#domain/run-events.ts";
import { canonicalJson } from "#domain/run-hashing.ts";
import {
  FleetSnapshotSchema,
  FleetTickReportSchema,
  type FleetSnapshot,
} from "#domain/schemas.ts";

const TickCompletedPayloadSchema = z.object({ report: FleetTickReportSchema });
const SnapshotPayloadSchema = z.object({ snapshot: FleetSnapshotSchema });
const ChangePayloadSchema = z.object({ change: z.string() });
const ACTIVE_STATUSES = new Set([
  "diagnosing",
  "editing",
  "verifying",
  "waiting-write-lease",
]);

function verifySnapshot(snapshot: FleetSnapshot): void {
  const numbers = snapshot.prs.map((pr) => pr.identity.number);
  if (new Set(numbers).size !== numbers.length) {
    throw new Error("Fleet snapshot contains duplicate PR numbers");
  }
  const expected = {
    open: snapshot.prs.length,
    green: snapshot.prs.filter((pr) => pr.classification === "green").length,
    active: snapshot.prs.filter((pr) => ACTIVE_STATUSES.has(pr.status)).length,
    queued: snapshot.prs.filter((pr) => pr.classification === "queued").length,
    pending: snapshot.prs.filter((pr) => pr.classification === "pending")
      .length,
    waiting: snapshot.prs.filter(
      (pr) => pr.classification === "waiting-for-answer",
    ).length,
    paused: snapshot.prs.filter((pr) => pr.classification === "paused").length,
  };
  const actual = {
    open: snapshot.open,
    green: snapshot.green,
    active: snapshot.active,
    queued: snapshot.queued,
    pending: snapshot.pending,
    waiting: snapshot.waiting,
    paused: snapshot.paused,
  };
  if (canonicalJson(expected) !== canonicalJson(actual)) {
    throw new Error(
      "Fleet snapshot aggregate counts diverge from its PR states",
    );
  }
}

function collectFleetChange(
  event: RecordedRunEvent,
  activeTickIds: Set<string>,
  tickChanges: Map<string, string[]>,
): void {
  const tickId = event.correlation.tickId;
  if (tickId === undefined || !activeTickIds.has(tickId)) {
    throw new Error(
      `fleet.change references a nonexistent or inactive tick: ${tickId ?? "missing"}`,
    );
  }
  const changes = tickChanges.get(tickId);
  if (changes === undefined) {
    throw new Error(`fleet.change has no change history for tick: ${tickId}`);
  }
  changes.push(ChangePayloadSchema.parse(event.payload).change);
}

function completeTick(
  event: RecordedRunEvent,
  activeTickIds: Set<string>,
  tickSnapshots: Map<string, FleetSnapshot>,
  tickChanges: Map<string, string[]>,
): void {
  const report = TickCompletedPayloadSchema.parse(event.payload).report;
  const tickId = event.correlation.tickId;
  const recorded = tickId === undefined ? undefined : tickSnapshots.get(tickId);
  if (
    recorded === undefined ||
    canonicalJson(recorded) !== canonicalJson(report.snapshot)
  ) {
    throw new Error(
      `Tick ${tickId ?? "without-id"} completed with a snapshot not emitted by that tick`,
    );
  }
  const changes = tickId === undefined ? undefined : tickChanges.get(tickId);
  if (
    changes === undefined ||
    canonicalJson(changes) !== canonicalJson(report.changes)
  ) {
    throw new Error(
      `Tick ${tickId ?? "without-id"} completed with changes not emitted by that tick`,
    );
  }
  if (tickId !== undefined) {
    tickSnapshots.delete(tickId);
    tickChanges.delete(tickId);
    activeTickIds.delete(tickId);
  }
}

type SnapshotReplayState = {
  tickSnapshots: Map<string, FleetSnapshot>;
  tickChanges: Map<string, string[]>;
  activeTickIds: Set<string>;
  finalSnapshot: FleetSnapshot | null;
};

function recordFleetSnapshot(
  event: RecordedRunEvent,
  state: SnapshotReplayState,
): void {
  const tickId = event.correlation.tickId;
  if (tickId === undefined || !state.activeTickIds.has(tickId)) {
    throw new Error(
      `fleet.snapshot references a nonexistent or inactive tick: ${tickId ?? "missing"}`,
    );
  }
  const parsed = SnapshotPayloadSchema.parse(event.payload).snapshot;
  verifySnapshot(parsed);
  state.finalSnapshot = parsed;
  state.tickSnapshots.set(tickId, parsed);
}

function applySnapshotEvent(
  event: RecordedRunEvent,
  state: SnapshotReplayState,
): void {
  if (event.kind === "tick.started") {
    const tickId = event.correlation.tickId;
    if (tickId !== undefined) {
      state.activeTickIds.add(tickId);
      state.tickChanges.set(tickId, []);
    }
    return;
  }
  if (event.kind === "fleet.change") {
    collectFleetChange(event, state.activeTickIds, state.tickChanges);
    return;
  }
  if (event.kind === "fleet.snapshot") {
    recordFleetSnapshot(event, state);
    return;
  }
  if (event.kind === "tick.completed") {
    completeTick(
      event,
      state.activeTickIds,
      state.tickSnapshots,
      state.tickChanges,
    );
    return;
  }
  if (event.kind === "tick.failed") {
    const tickId = event.correlation.tickId;
    if (tickId !== undefined) {
      state.tickSnapshots.delete(tickId);
      state.tickChanges.delete(tickId);
      state.activeTickIds.delete(tickId);
    }
    return;
  }
  if (event.kind === "shutdown.completed" || event.kind === "shutdown.failed") {
    const snapshot = SnapshotPayloadSchema.parse(event.payload).snapshot;
    verifySnapshot(snapshot);
    state.finalSnapshot = snapshot;
  }
}

export function replaySnapshots(
  events: RecordedRunEvent[],
  summary: RunSummary,
): FleetSnapshot | null {
  const state: SnapshotReplayState = {
    tickSnapshots: new Map<string, FleetSnapshot>(),
    tickChanges: new Map<string, string[]>(),
    activeTickIds: new Set<string>(),
    finalSnapshot: null,
  };
  for (const event of events) {
    applySnapshotEvent(event, state);
  }
  if (
    canonicalJson(state.finalSnapshot) !== canonicalJson(summary.finalSnapshot)
  ) {
    throw new Error("Summary final snapshot does not match replayed state");
  }
  return state.finalSnapshot;
}

export function verifyShutdownBoundary(events: RecordedRunEvent[]): void {
  const shutdownTerminalIndex = events.findIndex(
    (event) =>
      event.kind === "shutdown.completed" || event.kind === "shutdown.failed",
  );
  if (shutdownTerminalIndex === -1) {
    return;
  }
  const lateEvent = events
    .slice(shutdownTerminalIndex + 1)
    .find(
      (event) => event.kind !== "run.completed" && event.kind !== "run.failed",
    );
  if (lateEvent !== undefined) {
    throw new Error(`${lateEvent.kind} was recorded after shutdown terminal`);
  }
}
