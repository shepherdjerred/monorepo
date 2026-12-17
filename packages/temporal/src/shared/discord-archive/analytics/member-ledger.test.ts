import { describe, expect, test } from "vitest";
import {
  applySnapshotToLedger,
  ledgerDayCounts,
  ledgerPresentMembers,
  MemberLedgerSchema,
  type LedgerMemberSnapshot,
  type MemberLedger,
} from "#shared/discord-archive/analytics/member-ledger.ts";

const GUILD_ID = "1000000000000000001";
const SNAP_1 = "00000000-0000-4000-8000-000000000001";
const SNAP_2 = "00000000-0000-4000-8000-000000000002";
const SNAP_3 = "00000000-0000-4000-8000-000000000003";
const SNAP_4 = "00000000-0000-4000-8000-000000000004";
const ALICE = "2000000000000000001";
const BOB = "2000000000000000002";

function member(
  userId: string,
  joinedAt: string,
  overrides: Partial<LedgerMemberSnapshot> = {},
): LedgerMemberSnapshot {
  return {
    userId,
    username: `user-${userId.slice(-1)}`,
    globalName: null,
    bot: false,
    roleIds: [],
    joinedAt,
    ...overrides,
  };
}

function apply(
  ledger: MemberLedger | undefined,
  snapshotId: string,
  capturedAt: string,
  members: LedgerMemberSnapshot[],
) {
  return applySnapshotToLedger(ledger, {
    guildId: GUILD_ID,
    snapshotId,
    capturedAt,
    approximateMemberCount: members.length,
    members,
  });
}

function intervals(ledger: MemberLedger, userId: string) {
  return ledger.members[userId]?.intervals;
}

describe("member ledger", () => {
  test("starts from the first member list using each member's joined_at", () => {
    const { ledger, changed } = apply(
      undefined,
      SNAP_1,
      "2026-12-01T05:00:00.000Z",
      [member(ALICE, "2024-05-01T12:00:00.123000+00:00")],
    );
    expect(changed).toBe(true);
    expect(intervals(ledger, ALICE)).toEqual([
      { joinedAt: "2024-05-01T12:00:00.123Z", leftAt: null },
    ]);
    expect(ledger.memberCountByDay).toEqual({ "2026-12-01": 1 });
    expect(MemberLedgerSchema.parse(ledger)).toEqual(ledger);
  });

  test("records a new join and refreshes the profile of a present member", () => {
    const first = apply(undefined, SNAP_1, "2026-12-01T05:00:00.000Z", [
      member(ALICE, "2024-05-01T00:00:00.000Z"),
    ]).ledger;
    const { ledger } = apply(first, SNAP_2, "2026-12-02T05:00:00.000Z", [
      member(ALICE, "2024-05-01T00:00:00.000Z", {
        username: "alice-renamed",
        globalName: "Alice",
        roleIds: ["3000000000000000001"],
      }),
      member(BOB, "2026-12-01T20:00:00.000Z"),
    ]);
    expect(ledger.members[ALICE]).toMatchObject({
      username: "alice-renamed",
      globalName: "Alice",
      roleIds: ["3000000000000000001"],
    });
    expect(intervals(ledger, ALICE)).toHaveLength(1);
    expect(intervals(ledger, BOB)).toEqual([
      { joinedAt: "2026-12-01T20:00:00.000Z", leftAt: null },
    ]);
  });

  test("closes the interval of an absent member at the snapshot's capture time and keeps its profile", () => {
    const first = apply(undefined, SNAP_1, "2026-12-01T05:00:00.000Z", [
      member(ALICE, "2024-05-01T00:00:00.000Z"),
      member(BOB, "2024-06-01T00:00:00.000Z"),
    ]).ledger;
    const { ledger } = apply(first, SNAP_2, "2026-12-02T05:00:00.000Z", [
      member(ALICE, "2024-05-01T00:00:00.000Z"),
    ]);
    expect(intervals(ledger, BOB)).toEqual([
      {
        joinedAt: "2024-06-01T00:00:00.000Z",
        leftAt: "2026-12-02T05:00:00.000Z",
      },
    ]);
    expect(ledger.members[BOB]?.username).toBe("user-2");
    expect(ledgerPresentMembers(ledger).map((m) => m.userId)).toEqual([ALICE]);
    expect(ledgerDayCounts(ledger).leaves.get("2026-12-02")).toBe(1);
  });

  test("opens a second interval when a departed member rejoins", () => {
    const first = apply(undefined, SNAP_1, "2026-12-01T05:00:00.000Z", [
      member(BOB, "2024-06-01T00:00:00.000Z"),
    ]).ledger;
    const left = apply(first, SNAP_2, "2026-12-02T05:00:00.000Z", []).ledger;
    const { ledger } = apply(left, SNAP_3, "2026-12-03T05:00:00.000Z", [
      member(BOB, "2026-12-02T18:00:00.000Z"),
    ]);
    expect(intervals(ledger, BOB)).toEqual([
      {
        joinedAt: "2024-06-01T00:00:00.000Z",
        leftAt: "2026-12-02T05:00:00.000Z",
      },
      { joinedAt: "2026-12-02T18:00:00.000Z", leftAt: null },
    ]);
    const counts = ledgerDayCounts(ledger);
    expect(counts.joins.get("2026-12-02")).toBe(1);
    expect(counts.leaves.get("2026-12-02")).toBe(1);
  });

  test("detects a leave and rejoin between two snapshots from a later joined_at", () => {
    const first = apply(undefined, SNAP_1, "2026-12-01T05:00:00.000Z", [
      member(BOB, "2024-06-01T00:00:00.000Z"),
    ]).ledger;
    const { ledger } = apply(first, SNAP_2, "2026-12-02T05:00:00.000Z", [
      member(BOB, "2026-12-01T22:00:00.000Z"),
    ]);
    expect(intervals(ledger, BOB)).toEqual([
      {
        joinedAt: "2024-06-01T00:00:00.000Z",
        leftAt: "2026-12-01T22:00:00.000Z",
      },
      { joinedAt: "2026-12-01T22:00:00.000Z", leftAt: null },
    ]);
  });

  test("is idempotent when the snapshot the ledger already reflects is applied again", () => {
    const first = apply(undefined, SNAP_1, "2026-12-01T05:00:00.000Z", [
      member(ALICE, "2024-05-01T00:00:00.000Z"),
    ]).ledger;
    const again = apply(first, SNAP_1, "2026-12-01T05:00:00.000Z", [
      member(ALICE, "2024-05-01T00:00:00.000Z"),
      member(BOB, "2026-12-01T01:00:00.000Z"),
    ]);
    expect(again.changed).toBe(false);
    expect(again.ledger).toBe(first);
  });

  test("refuses an older or same-instant different snapshot and a different guild", () => {
    const first = apply(undefined, SNAP_2, "2026-12-02T05:00:00.000Z", [
      member(ALICE, "2024-05-01T00:00:00.000Z"),
    ]).ledger;
    expect(() => apply(first, SNAP_1, "2026-12-01T05:00:00.000Z", [])).toThrow(
      /refusing to apply snapshot/u,
    );
    expect(() => apply(first, SNAP_3, "2026-12-02T05:00:00.000Z", [])).toThrow(
      /refusing to apply snapshot/u,
    );
    expect(() =>
      applySnapshotToLedger(first, {
        guildId: "1000000000000000099",
        snapshotId: SNAP_4,
        capturedAt: "2026-12-04T05:00:00.000Z",
        approximateMemberCount: 0,
        members: [],
      }),
    ).toThrow(/belongs to guild/u);
    expect(() => apply(first, SNAP_2, "2026-12-02T06:00:00.000Z", [])).toThrow(
      /recorded snapshot/u,
    );
  });

  test("rejects broken member lists and impossible histories", () => {
    expect(() =>
      apply(undefined, SNAP_1, "2026-12-01T05:00:00.000Z", [
        member(ALICE, "2024-05-01T00:00:00.000Z"),
        member(ALICE, "2024-05-01T00:00:00.000Z"),
      ]),
    ).toThrow(/twice/u);
    const left = apply(
      apply(undefined, SNAP_1, "2026-12-01T05:00:00.000Z", [
        member(BOB, "2024-06-01T00:00:00.000Z"),
      ]).ledger,
      SNAP_2,
      "2026-12-02T05:00:00.000Z",
      [],
    ).ledger;
    expect(() =>
      apply(left, SNAP_3, "2026-12-03T05:00:00.000Z", [
        member(BOB, "2026-12-01T00:00:00.000Z"),
      ]),
    ).toThrow(/before its recorded departure/u);
  });

  test("keeps a per-day member count history by UTC day of capture", () => {
    const alice = member(ALICE, "2024-05-01T00:00:00.000Z");
    const first = applySnapshotToLedger(undefined, {
      guildId: GUILD_ID,
      snapshotId: SNAP_1,
      capturedAt: "2026-12-01T23:30:00.000Z",
      approximateMemberCount: 120,
      members: [alice],
    }).ledger;
    const { ledger } = applySnapshotToLedger(first, {
      guildId: GUILD_ID,
      snapshotId: SNAP_2,
      capturedAt: "2026-12-02T00:30:00.000+00:00",
      approximateMemberCount: 121,
      members: [alice],
    });
    expect(ledgerDayCounts(ledger).memberCount).toEqual(
      new Map([
        ["2026-12-01", 120],
        ["2026-12-02", 121],
      ]),
    );
  });
});
