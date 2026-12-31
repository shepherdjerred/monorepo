import type { LeaguePuuid, RankedQueueType } from "@scout-for-lol/data";
import { prisma, type ExtendedPrismaClient } from "#src/database/index.ts";
import {
  rankChangeRows,
  type RankHistoryRecord,
} from "#src/report-lake/rank-changes/rank-change-rows.ts";

/** A recorded ranked game and the LP it gained or lost its account. */
export type RecordedLpChange = RankHistoryRecord & {
  rankBefore: string | null;
  /** When the game ended, or was captured for the oldest records. */
  playedAt: Date;
  /** `null` when unknown, for the reasons `rankChangeRows` gives. */
  lpChange: number | null;
};

/**
 * The ranked games these accounts have recorded from `from` until `to`, each
 * with its LP change.
 *
 * It gives the same changes as `rank_changes` in the report lake, but as they
 * stand now. A change depends on the games either side, so each ladder is read
 * with the game after the period, which can show that a rank was captured too
 * late, and twenty before it: one would do, but after an outage several in a row
 * can hold ranks that came too late.
 */
export async function loadLpChanges(
  input: {
    puuids: readonly LeaguePuuid[];
    queues: readonly RankedQueueType[];
    from: Date;
    to?: Date;
  },
  prismaClient: ExtendedPrismaClient = prisma,
): Promise<RecordedLpChange[]> {
  if (input.puuids.length === 0) return [];
  const from = input.from.toISOString();
  const to = input.to?.toISOString() ?? "infinity";
  const records = await prismaClient.$queryRaw<
    (Omit<RecordedLpChange, "lpChange"> & { inPeriod: boolean })[]
  >`
    WITH ladder AS (
      SELECT account.puuid, queue.name
      FROM unnest(${[...input.puuids]}::text[]) AS account(puuid)
      CROSS JOIN unnest(${[...input.queues]}::text[]) AS queue(name)
    ), period AS (
      SELECT ${from}::timestamptz AT TIME ZONE 'UTC' AS starts,
             ${to}::timestamptz AT TIME ZONE 'UTC' AS ends
    )
    SELECT near.id, near."matchId", near.puuid, near."queueType",
           near."rankBefore", near."rankAfter", near."matchGameEndAt",
           near."capturedAt", near."playedAt", near."inPeriod"
    FROM ladder CROSS JOIN period CROSS JOIN LATERAL (
      (
        SELECT history.*, played.at AS "playedAt", TRUE AS "inPeriod"
        FROM "MatchRankHistory" history,
             LATERAL (SELECT coalesce("matchGameEndAt", "capturedAt")) played(at)
        WHERE history.puuid = ladder.puuid AND "queueType" = ladder.name
          AND played.at BETWEEN period.starts AND period.ends
      ) UNION ALL (
        SELECT history.*, played.at, FALSE
        FROM "MatchRankHistory" history,
             LATERAL (SELECT coalesce("matchGameEndAt", "capturedAt")) played(at)
        WHERE history.puuid = ladder.puuid AND "queueType" = ladder.name
          AND played.at < period.starts AND "rankAfter" <> ''
        ORDER BY played.at DESC, id DESC
        LIMIT 20
      ) UNION ALL (
        SELECT history.*, played.at, FALSE
        FROM "MatchRankHistory" history,
             LATERAL (SELECT coalesce("matchGameEndAt", "capturedAt")) played(at)
        WHERE history.puuid = ladder.puuid AND "queueType" = ladder.name
          AND played.at > period.ends AND "rankAfter" <> ''
        ORDER BY played.at, id
        LIMIT 1
      )
    ) near`;
  const byAccount = Map.groupBy(records, (record) => record.puuid);
  return [...byAccount.values()].flatMap((account) => {
    const changes = new Map(
      rankChangeRows(account).map((row) => [row.match_id, row.lp_change]),
    );
    return account.flatMap(({ inPeriod, ...record }) =>
      inPeriod
        ? [{ ...record, lpChange: changes.get(record.matchId) ?? null }]
        : [],
    );
  });
}
