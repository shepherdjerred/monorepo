import { z } from "zod/v4";
import {
  DiscordSnowflakeSchema,
  IsoTimestampSchema,
} from "#shared/discord-archive/discord-archive-schemas.ts";
import { compareSnowflakes } from "#shared/discord-archive/discord-archive-projection.ts";

/**
 * The member ledger turns a series of full member lists into join and leave
 * history. Discord only exposes who is in the guild now, so the ledger keeps
 * each member's membership intervals across daily snapshots:
 *
 * - present with an open interval: the profile is refreshed;
 * - present with no open interval: a new interval opens at `joined_at`;
 * - present with an open interval but a later `joined_at`: the member left and
 *   rejoined between two snapshots, so the old interval closes at the new
 *   `joined_at` (the earliest moment the departure is known to be before) and a
 *   new one opens;
 * - absent with an open interval: the interval closes at the snapshot's
 *   `capturedAt`.
 *
 * Members who left before the first ledger snapshot are invisible, so history
 * before the ledger starts shows only the joins of members still present.
 */

const LedgerIntervalSchema = z
  .object({
    joinedAt: IsoTimestampSchema,
    leftAt: IsoTimestampSchema.nullable(),
  })
  .strict();

const LedgerMemberSchema = z
  .object({
    username: z.string().min(1),
    globalName: z.string().nullable(),
    bot: z.boolean(),
    roleIds: z.array(DiscordSnowflakeSchema),
    intervals: z.array(LedgerIntervalSchema).min(1),
  })
  .strict();

const UtcDaySchema = z.iso.date();

export const MemberLedgerSchema = z
  .object({
    schemaVersion: z.literal(1),
    guildId: DiscordSnowflakeSchema,
    /** The snapshot this ledger was last updated from; never moves backward. */
    lastSnapshotId: z.uuid(),
    capturedAt: IsoTimestampSchema,
    /** Discord's approximate member count, by UTC day of the capturing snapshot. */
    memberCountByDay: z.record(UtcDaySchema, z.number().int().nonnegative()),
    members: z.record(DiscordSnowflakeSchema, LedgerMemberSchema),
  })
  .strict()
  .superRefine((ledger, context) => {
    for (const [userId, member] of Object.entries(ledger.members)) {
      member.intervals.forEach((interval, index) => {
        const isLast = index === member.intervals.length - 1;
        if (!isLast && interval.leftAt === null) {
          context.addIssue({
            code: "custom",
            message: `member ${userId} has an open interval before its last`,
            path: ["members", userId, "intervals", index],
          });
        }
        if (
          interval.leftAt !== null &&
          Date.parse(interval.leftAt) < Date.parse(interval.joinedAt)
        ) {
          context.addIssue({
            code: "custom",
            message: `member ${userId} left before it joined`,
            path: ["members", userId, "intervals", index],
          });
        }
      });
    }
  });
export type MemberLedger = z.infer<typeof MemberLedgerSchema>;

export type LedgerMemberSnapshot = {
  userId: string;
  username: string;
  globalName: string | null;
  bot: boolean;
  roleIds: readonly string[];
  /** Discord's `joined_at`, any ISO offset. */
  joinedAt: string;
};

export type LedgerSnapshotInput = {
  guildId: string;
  snapshotId: string;
  capturedAt: string;
  approximateMemberCount: number;
  members: readonly LedgerMemberSnapshot[];
};

export function ledgerObjectKey(guildId: string): string {
  return `guilds/${guildId}/derived/analytics/member-ledger.json`;
}

/** The UTC calendar day (YYYY-MM-DD) of an ISO timestamp. */
export function utcDay(timestamp: string): string {
  const milliseconds = Date.parse(timestamp);
  if (!Number.isFinite(milliseconds)) {
    throw new TypeError(`invalid ISO timestamp: ${timestamp}`);
  }
  return new Date(milliseconds).toISOString().slice(0, 10);
}

/** The canonical `...Z` form Analytics' contract accepts (no offsets). */
export function normalizeInstant(timestamp: string): string {
  const milliseconds = Date.parse(timestamp);
  if (!Number.isFinite(milliseconds)) {
    throw new TypeError(`invalid ISO timestamp: ${timestamp}`);
  }
  return new Date(milliseconds).toISOString();
}

function assertSnapshotIsNewer(
  ledger: MemberLedger,
  input: LedgerSnapshotInput,
): void {
  if (Date.parse(input.capturedAt) <= Date.parse(ledger.capturedAt)) {
    throw new Error(
      `refusing to apply snapshot ${input.snapshotId} captured ${input.capturedAt} to a member ledger already at snapshot ${ledger.lastSnapshotId} captured ${ledger.capturedAt}`,
    );
  }
}

type LedgerMember = MemberLedger["members"][string];

function applyPresentMember(
  existing: LedgerMember | undefined,
  member: LedgerMemberSnapshot,
): LedgerMember {
  const joinedAt = normalizeInstant(member.joinedAt);
  const profile = {
    username: member.username,
    globalName: member.globalName,
    bot: member.bot,
    roleIds: [...member.roleIds],
  };
  if (existing === undefined) {
    return { ...profile, intervals: [{ joinedAt, leftAt: null }] };
  }
  const last = existing.intervals.at(-1);
  if (last === undefined) {
    throw new Error(`member ${member.userId} has no intervals`);
  }
  if (last.leftAt === null) {
    if (Date.parse(joinedAt) > Date.parse(last.joinedAt)) {
      return {
        ...profile,
        intervals: [
          ...existing.intervals.slice(0, -1),
          { joinedAt: last.joinedAt, leftAt: joinedAt },
          { joinedAt, leftAt: null },
        ],
      };
    }
    return { ...profile, intervals: existing.intervals };
  }
  if (Date.parse(joinedAt) < Date.parse(last.leftAt)) {
    throw new Error(
      `member ${member.userId} rejoined at ${joinedAt}, before its recorded departure at ${last.leftAt}`,
    );
  }
  return {
    ...profile,
    intervals: [...existing.intervals, { joinedAt, leftAt: null }],
  };
}

function closeAbsentMember(
  userId: string,
  existing: LedgerMember,
  capturedAt: string,
): LedgerMember {
  const last = existing.intervals.at(-1);
  if (last === undefined || last.leftAt !== null) {
    return existing;
  }
  if (Date.parse(capturedAt) < Date.parse(last.joinedAt)) {
    throw new Error(
      `member ${userId} is absent at ${capturedAt}, before it joined at ${last.joinedAt}`,
    );
  }
  return {
    ...existing,
    intervals: [
      ...existing.intervals.slice(0, -1),
      { joinedAt: last.joinedAt, leftAt: capturedAt },
    ],
  };
}

function checkSnapshotOrder(
  current: MemberLedger,
  input: LedgerSnapshotInput,
  capturedAt: string,
): void {
  if (current.guildId !== input.guildId) {
    throw new Error(
      `member ledger belongs to guild ${current.guildId}, not ${input.guildId}`,
    );
  }
  if (
    current.lastSnapshotId === input.snapshotId &&
    Date.parse(current.capturedAt) !== Date.parse(capturedAt)
  ) {
    throw new Error(
      `member ledger recorded snapshot ${input.snapshotId} at ${current.capturedAt}, not ${capturedAt}`,
    );
  }
  if (current.lastSnapshotId !== input.snapshotId) {
    assertSnapshotIsNewer(current, { ...input, capturedAt });
  }
}

function indexPresentMembers(
  members: readonly LedgerMemberSnapshot[],
): Map<string, LedgerMemberSnapshot> {
  const present = new Map<string, LedgerMemberSnapshot>();
  for (const member of members) {
    if (present.has(member.userId)) {
      throw new Error(`snapshot lists member ${member.userId} twice`);
    }
    present.set(member.userId, member);
  }
  return present;
}

/**
 * Applies one snapshot's member list to the ledger (or starts a new one).
 * Re-applying the snapshot the ledger was last updated from is a no-op;
 * applying any older or same-instant different snapshot throws.
 */
export function applySnapshotToLedger(
  current: MemberLedger | undefined,
  input: LedgerSnapshotInput,
): { ledger: MemberLedger; changed: boolean } {
  const capturedAt = normalizeInstant(input.capturedAt);
  if (current !== undefined) {
    checkSnapshotOrder(current, input, capturedAt);
    if (current.lastSnapshotId === input.snapshotId) {
      return { ledger: current, changed: false };
    }
  }
  const present = indexPresentMembers(input.members);
  const previous = current?.members ?? {};
  const members: MemberLedger["members"] = {};
  const userIds = [
    ...new Set([...Object.keys(previous), ...present.keys()]),
  ].toSorted(compareSnowflakes);
  for (const userId of userIds) {
    const existing = previous[userId];
    const member = present.get(userId);
    if (member !== undefined) {
      members[userId] = applyPresentMember(existing, member);
    } else if (existing !== undefined) {
      members[userId] = closeAbsentMember(userId, existing, capturedAt);
    }
  }
  const ledger = MemberLedgerSchema.parse({
    schemaVersion: 1,
    guildId: input.guildId,
    lastSnapshotId: input.snapshotId,
    capturedAt,
    memberCountByDay: {
      ...current?.memberCountByDay,
      [utcDay(capturedAt)]: input.approximateMemberCount,
    },
    members,
  });
  return { ledger, changed: true };
}

export type LedgerPublishMember = {
  userId: string;
  username: string;
  globalName: string | null;
  bot: boolean;
  joinedAt: string;
  roleIds: string[];
};

/** Members with an open interval, which after an apply are exactly the snapshot's members. */
export function ledgerPresentMembers(
  ledger: MemberLedger,
): LedgerPublishMember[] {
  const present: LedgerPublishMember[] = [];
  for (const userId of Object.keys(ledger.members).toSorted(
    compareSnowflakes,
  )) {
    const member = ledger.members[userId];
    const open = member?.intervals.at(-1);
    if (member === undefined || open === undefined || open.leftAt !== null) {
      continue;
    }
    present.push({
      userId,
      username: member.username,
      globalName: member.globalName,
      bot: member.bot,
      joinedAt: open.joinedAt,
      roleIds: member.roleIds,
    });
  }
  return present;
}

export type LedgerDayCounts = {
  joins: Map<string, number>;
  leaves: Map<string, number>;
  memberCount: Map<string, number>;
};

/** Per-UTC-day joins and leaves from interval boundaries, plus the recorded member counts. */
export function ledgerDayCounts(ledger: MemberLedger): LedgerDayCounts {
  const joins = new Map<string, number>();
  const leaves = new Map<string, number>();
  for (const member of Object.values(ledger.members)) {
    for (const interval of member.intervals) {
      const joinDay = utcDay(interval.joinedAt);
      joins.set(joinDay, (joins.get(joinDay) ?? 0) + 1);
      if (interval.leftAt !== null) {
        const leaveDay = utcDay(interval.leftAt);
        leaves.set(leaveDay, (leaves.get(leaveDay) ?? 0) + 1);
      }
    }
  }
  return {
    joins,
    leaves,
    memberCount: new Map(Object.entries(ledger.memberCountByDay)),
  };
}
