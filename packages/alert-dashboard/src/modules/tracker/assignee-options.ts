import type { TrackerActorSummary } from "./contract.ts";

function actorGroupKey(actor: TrackerActorSummary): string {
  const trimmedName = actor.name.trim().toLowerCase();
  if (trimmedName !== "") return trimmedName;
  const colon = actor.key.indexOf(":");
  return (colon === -1 ? actor.key : actor.key.slice(0, colon)).toLowerCase();
}

function compareByLabel(
  a: TrackerActorSummary,
  b: TrackerActorSummary,
): number {
  return (
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
    a.key.localeCompare(b.key)
  );
}

function isNewerSession(
  candidate: TrackerActorSummary,
  existing: TrackerActorSummary,
): boolean {
  const seenCmp = (candidate.lastSeenAt ?? "").localeCompare(
    existing.lastSeenAt ?? "",
  );
  if (seenCmp !== 0) return seenCmp > 0;
  return candidate.key.localeCompare(existing.key) < 0;
}

function upsertIfNewer(
  map: Map<string, TrackerActorSummary>,
  bucket: string,
  actor: TrackerActorSummary,
): void {
  const existing = map.get(bucket);
  if (existing === undefined || isNewerSession(actor, existing)) {
    map.set(bucket, actor);
  }
}

/**
 * Deduplicates Tracker actors for an assignee `<select>` dropdown:
 * - Humans appear first, deduplicated by `key`.
 * - Non-human actors (agents/runners) collapse to one option per display name
 *   (picking the most recently seen session when `lastSeenAt` is available).
 * - If `currentAssignee` belongs to a collapsed older session (or is absent
 *   from `actors`), its exact `key` is used for its group so the `<select>`
 *   preserves the active assignment without duplicate labels.
 */
export function dedupeAssigneeActors(
  actors: readonly TrackerActorSummary[],
  currentAssignee?: TrackerActorSummary | null,
): readonly TrackerActorSummary[] {
  const humansByKey = new Map<string, TrackerActorSummary>();
  const nonHumansByGroup = new Map<string, TrackerActorSummary>();

  for (const actor of actors) {
    if (actor.kind === "human") {
      upsertIfNewer(humansByKey, actor.key, actor);
    } else {
      upsertIfNewer(nonHumansByGroup, actorGroupKey(actor), actor);
    }
  }

  if (currentAssignee !== null && currentAssignee !== undefined) {
    if (currentAssignee.kind === "human") {
      if (!humansByKey.has(currentAssignee.key)) {
        humansByKey.set(currentAssignee.key, currentAssignee);
      }
    } else {
      nonHumansByGroup.set(actorGroupKey(currentAssignee), currentAssignee);
    }
  }

  return [
    ...[...humansByKey.values()].sort(compareByLabel),
    ...[...nonHumansByGroup.values()].sort(compareByLabel),
  ];
}
