import {
  RankedQueueTypeSchema,
  type LeaguePuuid,
  type Rank,
  type RankedQueueType,
} from "@scout-for-lol/data";
import {
  prisma,
  type Db,
  type ExtendedPrismaClient,
} from "#src/database/index.ts";
import {
  rankChanges,
  type RankHistoryRecord,
} from "#src/report-lake/rank-changes/rank-change-rows.ts";

/** A recorded ranked game and the LP it gained or lost its account. */
export type RecordedLpChange = RankHistoryRecord & {
  rankBefore: string | null;
  /** When the game ended, or was captured for the oldest records. */
  playedAt: Date;
  /** `null` when unknown, for the reasons `rankChanges` gives. */
  lpChange: number | null;
  /** The rank `lpChange` runs from; `null` when the change is unknown. */
  previousRank: Rank | null;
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
  prismaClient: Pick<Db, "$queryRaw"> = prisma,
): Promise<RecordedLpChange[]> {
  if (input.puuids.length === 0) return [];
  const from = input.from.toISOString();
  const to = input.to?.toISOString() ?? "infinity";
  const records = await prismaClient.$queryRaw<
    (Omit<RecordedLpChange, "lpChange" | "previousRank"> & {
      inPeriod: boolean;
    })[]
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
      rankChanges(account).map((change) => [change.record.id, change]),
    );
    return account.flatMap(({ inPeriod, ...record }) => {
      if (!inPeriod) return [];
      const change = changes.get(record.id);
      return [
        {
          ...record,
          lpChange: change?.lpChange ?? null,
          previousRank: change?.previousRank ?? null,
        },
      ];
    });
  });
}

/** The LP change of each of these records whose change is known, by its id. */
export async function lpChangesOfRecords(
  records: readonly {
    id: number;
    puuid: LeaguePuuid;
    queueType: string;
    matchGameEndAt: Date | null;
    capturedAt: Date;
  }[],
  prismaClient: ExtendedPrismaClient = prisma,
): Promise<Map<number, number>> {
  if (records.length === 0) return new Map();
  const playedAt = records.map((record) =>
    (record.matchGameEndAt ?? record.capturedAt).getTime(),
  );
  const games = await loadLpChanges(
    {
      puuids: [...new Set(records.map((record) => record.puuid))],
      queues: [
        ...new Set(
          records.map((record) =>
            RankedQueueTypeSchema.parse(record.queueType),
          ),
        ),
      ],
      from: new Date(Math.min(...playedAt)),
      to: new Date(Math.max(...playedAt)),
    },
    prismaClient,
  );
  const wanted = new Set(records.map((record) => record.id));
  return new Map(
    games.flatMap(({ id, lpChange }) =>
      lpChange !== null && wanted.has(id) ? [[id, lpChange] as const] : [],
    ),
  );
}
