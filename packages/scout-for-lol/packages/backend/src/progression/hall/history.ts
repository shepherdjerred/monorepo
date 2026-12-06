import {
  HallRecordEvidenceSchema,
  type HallCandidate,
  type HallRecordId,
} from "@scout-for-lol/data";
import {
  addHallCandidate,
  hallCellKey,
  hallHolderFor,
  type HallStandings,
  type HallTrackedAccount,
} from "./rankings.ts";
import {
  queryHallStandings,
  type HallStandingsBefore,
} from "./standings-query.ts";

/** Fold eligible lake history using the same scoring and tie rules as live play. */
export async function calculateHallStandings(options: {
  readonly accounts: readonly HallTrackedAccount[];
  readonly targetCellKeys: ReadonlySet<string>;
  readonly recordIds: readonly HallRecordId[];
  readonly before?: HallStandingsBefore;
  readonly initial?: ReadonlyMap<string, HallStandings>;
  readonly lakeDir?: string;
  readonly onProgress?: ((rows: number) => void) | undefined;
}): Promise<Map<string, HallStandings>> {
  const values = new Map(options.initial);
  if (
    options.accounts.length === 0 ||
    options.targetCellKeys.size === 0 ||
    options.recordIds.length === 0
  ) {
    return values;
  }

  const holdersByPuuid = new Map(
    options.accounts.map((account) => [account.puuid, hallHolderFor(account)]),
  );

  const rows = await queryHallStandings({
    accounts: options.accounts,
    targetCellKeys: options.targetCellKeys,
    recordIds: options.recordIds,
    before: options.before,
    lakeDir: options.lakeDir,
    onProgress: options.onProgress,
  });

  for (const row of rows) {
    const holder = holdersByPuuid.get(row.puuid);
    if (holder === undefined) {
      throw new Error(`Hall lake returned unrequested PUUID ${row.puuid}`);
    }
    if (row.val === null) {
      throw new Error(
        `Hall record ${row.record_id} read an unstated statistic`,
      );
    }
    const candidate: HallCandidate = {
      queueFamilyId: row.queue_family_id,
      recordId: row.record_id,
      value: row.val,
      holder,
      evidence: HallRecordEvidenceSchema.parse({
        matchId: row.match_id,
        gameEndAt: new Date(row.game_end_ms).toISOString(),
        value: row.val,
        holder,
      }),
    };
    const key = hallCellKey(row.queue_family_id, row.record_id);
    values.set(key, addHallCandidate(values.get(key) ?? [], candidate));
  }

  return values;
}
