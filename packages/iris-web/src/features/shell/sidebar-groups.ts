import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";

export type RecencyBucketLabel =
  | "Today"
  | "Yesterday"
  | "Previous 7 days"
  | "Previous 30 days"
  | "Older";

export type SessionRecencyGroup = {
  readonly label: RecencyBucketLabel;
  readonly sessions: readonly SessionMeta[];
};

const MS_PER_DAY = 86_400_000;

const BUCKET_ORDER: readonly RecencyBucketLabel[] = [
  "Today",
  "Yesterday",
  "Previous 7 days",
  "Previous 30 days",
  "Older",
];

function startOfLocalDayMs(date: Date): number {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  ).getTime();
}

function classifyRecencyBucket(
  updatedAtIso: string,
  todayStartMs: number,
): RecencyBucketLabel {
  const parsed = new Date(updatedAtIso);
  if (Number.isNaN(parsed.getTime())) return "Older";
  const itemDayMs = startOfLocalDayMs(parsed);
  const diffDays = Math.round((todayStartMs - itemDayMs) / MS_PER_DAY);
  if (diffDays <= 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  if (diffDays <= 7) return "Previous 7 days";
  if (diffDays <= 30) return "Previous 30 days";
  return "Older";
}

export function groupSessionsByRecency(
  sessions: readonly SessionMeta[],
  now: Date | number = Date.now(),
): readonly SessionRecencyGroup[] {
  const nowDate = now instanceof Date ? now : new Date(now);
  const todayStartMs = startOfLocalDayMs(nowDate);
  const buckets = new Map<RecencyBucketLabel, SessionMeta[]>();

  for (const session of sessions) {
    if (
      session.kind !== "topic" ||
      session.archivedAt !== null ||
      session.pinned
    ) {
      continue;
    }
    const label = classifyRecencyBucket(session.updatedAt, todayStartMs);
    const existing = buckets.get(label);
    if (existing === undefined) {
      buckets.set(label, [session]);
    } else {
      existing.push(session);
    }
  }

  const groups: SessionRecencyGroup[] = [];
  for (const label of BUCKET_ORDER) {
    const items = buckets.get(label);
    if (items !== undefined && items.length > 0) {
      groups.push({ label, sessions: items });
    }
  }
  return groups;
}
