import {
  ChampionMetaFileSchema,
  MatchupFileSchema,
  META_SERVING_VERSION,
  META_TIER_LOWER_BOUNDS,
  MetaBracketSchema,
  MetaRoleSchema,
  type ChampionMetaFile,
  type ChampionSlice,
  type MatchupFile,
  type MetaContext,
  type MetaManifest,
  type MetaThresholds,
  type MetaTierGrade,
  type TierEntry,
  type TierFile,
} from "@scout-for-lol/data/meta/meta-serving.ts";
import {
  entriesOf,
  matchupLanesOf,
  matchupSpellsOf,
  type RollupRow,
  type SliceRows,
} from "#src/meta/meta-entries.ts";
import {
  assembleManifest,
  assembleTiers,
  queueLabel,
} from "#src/meta/meta-manifest.ts";
import { wilsonInterval } from "#src/meta/wilson.ts";

/**
 * Pure assembly of the serving files from the roll-up's aggregated rows: no
 * I/O, so the shape, the minimum samples, the Wilson intervals and the tier
 * grades are all testable without DuckDB.
 *
 * It has two parts, so the roll-up never holds every champion's rows at once.
 * The overview rows (`META_OVERVIEW_KINDS`) are few and give the manifest,
 * the tier files, every champion's name and each slice's headline figures.
 * The other rows are only needed for the files of their own champion.
 */

export type MetaChampionFiles = {
  champions: Map<number, ChampionMetaFile>;
  matchups: Map<number, MatchupFile>;
};

export type MetaAssembly = {
  manifest: MetaManifest;
  tiers: Map<string, TierFile>;
  /** Every champion that gets a file. */
  championIds: number[];
  slices: number;
  /** The files of `championIds`, from all of those champions' detail rows. */
  championFiles: (
    championIds: readonly number[],
    detailRows: readonly RollupRow[],
  ) => MetaChampionFiles;
};

export function gradeForLowerBound(lower: number): MetaTierGrade {
  for (const [grade, bound] of META_TIER_LOWER_BOUNDS) {
    if (lower >= bound) return grade;
  }
  return "D";
}

type ChampionTotals = { row: RollupRow; games: number; wins: number };

const stratumOf = (row: RollupRow): string =>
  `${row.patch}|${row.queue_id.toString()}|${row.bracket}`;
const sliceOf = (row: RollupRow): string =>
  `${stratumOf(row)}|${row.role}|${row.champion_id.toString()}`;
const championOf = (row: RollupRow): string =>
  `${stratumOf(row)}|${row.champion_id.toString()}`;

type OverviewIndex = {
  matches: Map<string, number>;
  bans: Map<string, number>;
  slices: Map<string, ChampionTotals>;
  championGames: Map<string, number>;
  nameVotes: Map<number, Map<string, number>>;
};

function addChampionRow(index: OverviewIndex, row: RollupRow): void {
  const key = sliceOf(row);
  const existing = index.slices.get(key);
  if (existing === undefined) {
    index.slices.set(key, { row, games: row.games, wins: row.wins });
  } else {
    existing.games += row.games;
    existing.wins += row.wins;
  }
  const total = championOf(row);
  index.championGames.set(
    total,
    (index.championGames.get(total) ?? 0) + row.games,
  );
  const votes = index.nameVotes.get(row.champion_id) ?? new Map();
  votes.set(row.key1, (votes.get(row.key1) ?? 0) + row.games);
  index.nameVotes.set(row.champion_id, votes);
}

function indexOverviewRows(rows: readonly RollupRow[]): OverviewIndex {
  const index: OverviewIndex = {
    matches: new Map(),
    bans: new Map(),
    slices: new Map(),
    championGames: new Map(),
    nameVotes: new Map(),
  };
  for (const row of rows) {
    if (row.kind === "champion") {
      addChampionRow(index, row);
      continue;
    }
    if (row.kind === "ban") {
      index.bans.set(championOf(row), row.games);
      continue;
    }
    if (row.kind !== "matches") {
      throw new Error(`A ${row.kind} row is not an overview row`);
    }
    index.matches.set(stratumOf(row), row.games);
  }
  return index;
}

function indexDetailRows(rows: readonly RollupRow[]): Map<string, SliceRows> {
  const detail = new Map<string, SliceRows>();
  for (const row of rows) {
    const key = sliceOf(row);
    const slice: SliceRows = detail.get(key) ?? new Map();
    pushTo(slice, row.kind, row);
    detail.set(key, slice);
  }
  return detail;
}

function championNames(index: OverviewIndex): Map<number, string> {
  const names = new Map<number, string>();
  for (const [championId, votes] of index.nameVotes) {
    const [winner] = [...votes].toSorted(
      ([leftName, left], [rightName, right]) =>
        right - left || leftName.localeCompare(rightName),
    );
    if (winner !== undefined) names.set(championId, winner[0]);
  }
  return names;
}

function contextOf(row: RollupRow): MetaContext {
  return {
    patch: row.patch,
    queueId: row.queue_id,
    queue: queueLabel(row.queue_id),
    bracket: MetaBracketSchema.parse(row.bracket),
  };
}

/** What the overview rows say about one served slice. */
type SliceOverview = {
  key: string;
  stratum: string;
  championId: number;
  wins: number;
  figures: Pick<
    ChampionSlice,
    | "context"
    | "sample"
    | "winRate"
    | "pickRate"
    | "banRate"
    | "roleShare"
    | "tier"
  >;
};

function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const values = map.get(key);
  if (values === undefined) map.set(key, [value]);
  else values.push(value);
}

function assembleSlices(
  index: OverviewIndex,
  thresholds: MetaThresholds,
): SliceOverview[] {
  const slices: SliceOverview[] = [];
  for (const [key, champion] of [...index.slices].toSorted(([left], [right]) =>
    left.localeCompare(right),
  )) {
    if (champion.games < thresholds.minSliceGames) continue;
    const { row } = champion;
    const stratum = stratumOf(row);
    const stratumMatches = index.matches.get(stratum);
    if (stratumMatches === undefined) {
      throw new Error(
        `Stratum ${stratum} has champion rows but no match count`,
      );
    }
    const winRate = wilsonInterval(champion.wins, champion.games);
    slices.push({
      key,
      stratum,
      championId: row.champion_id,
      wins: champion.wins,
      figures: {
        context: { ...contextOf(row), role: MetaRoleSchema.parse(row.role) },
        sample: { games: champion.games, matches: stratumMatches },
        winRate,
        pickRate: wilsonInterval(
          champion.games,
          Math.max(stratumMatches, champion.games),
        ),
        banRate: wilsonInterval(
          index.bans.get(championOf(row)) ?? 0,
          stratumMatches,
        ),
        roleShare: wilsonInterval(
          champion.games,
          index.championGames.get(championOf(row)) ?? champion.games,
        ),
        tier: gradeForLowerBound(winRate.lower),
      },
    });
  }
  return slices;
}

function tierEntriesOf(
  slices: readonly SliceOverview[],
  nameOf: (championId: number) => string,
): Map<string, TierEntry[]> {
  const entries = new Map<string, TierEntry[]>();
  for (const { stratum, championId, wins, figures } of slices) {
    pushTo(entries, stratum, {
      championId,
      championName: nameOf(championId),
      role: figures.context.role,
      tier: figures.tier,
      games: figures.sample.games,
      wins,
      winRate: figures.winRate,
      pickRate: figures.pickRate,
      banRate: figures.banRate,
    });
  }
  return entries;
}

function opponentsOf(
  rows: SliceRows,
  nameOf: (championId: number) => string,
): MatchupFile["slices"][number]["opponents"] {
  const spellsByOpponent = matchupSpellsOf(rows);
  const lanesByOpponent = matchupLanesOf(rows);
  return (rows.get("matchup") ?? [])
    .map((entry) => ({
      championId: Number(entry.key1),
      championName: nameOf(Number(entry.key1)),
      games: entry.games,
      wins: entry.wins,
      winRate: wilsonInterval(entry.wins, entry.games),
      spells: spellsByOpponent.get(entry.key1) ?? [],
    }))
    .map((opponent) => {
      const lane = lanesByOpponent.get(String(opponent.championId));
      return lane === undefined ? opponent : { ...opponent, lane };
    })
    .toSorted(
      (left, right) =>
        right.games - left.games || left.championId - right.championId,
    );
}

/** The manifest and tier files, and how to build each champion's files. */
export function startMetaAssembly(input: {
  /** Every row of the `META_OVERVIEW_KINDS`, for all champions. */
  overviewRows: readonly RollupRow[];
  days: readonly string[];
  /** The retained ingest days whose partials hold lane rows. */
  laneDays: readonly string[];
  buildId: string;
  now: Date;
  thresholds: MetaThresholds;
}): MetaAssembly {
  const { buildId, days, laneDays, now, thresholds } = input;
  const index = indexOverviewRows(input.overviewRows);
  const names = championNames(index);
  const nameOf = (championId: number): string => {
    const name = names.get(championId);
    if (name === undefined) {
      throw new Error(
        `Champion ${championId.toString()} has no name in the partials`,
      );
    }
    return name;
  };
  const slices = assembleSlices(index, thresholds);
  const slicesByChampion = new Map<number, SliceOverview[]>();
  for (const slice of slices) {
    pushTo(slicesByChampion, slice.championId, slice);
  }
  const championIds = [...slicesByChampion.keys()].toSorted(
    (left, right) => left - right,
  );
  const tiers = assembleTiers(
    tierEntriesOf(slices, nameOf),
    index.matches,
    buildId,
  );
  const manifest = assembleManifest({
    tiers,
    champions: championIds.map((id) => ({ id, name: nameOf(id) })),
    days,
    laneDays,
    buildId,
    now,
    thresholds,
  });

  const championFiles: MetaAssembly["championFiles"] = (ids, detailRows) => {
    const detail = indexDetailRows(detailRows);
    const files: MetaChampionFiles = {
      champions: new Map(),
      matchups: new Map(),
    };
    for (const championId of ids) {
      const header = {
        schemaVersion: META_SERVING_VERSION,
        buildId,
        championId,
        championName: nameOf(championId),
      };
      const championSlices: ChampionSlice[] = [];
      const matchupSlices: MatchupFile["slices"] = [];
      for (const { key, figures } of slicesByChampion.get(championId) ?? []) {
        const rows: SliceRows = detail.get(key) ?? new Map();
        championSlices.push({
          ...figures,
          ...entriesOf(rows, figures.sample.games),
        });
        const opponents = opponentsOf(rows, nameOf);
        if (opponents.length > 0) {
          matchupSlices.push({ context: figures.context, opponents });
        }
      }
      files.champions.set(
        championId,
        ChampionMetaFileSchema.parse({ ...header, slices: championSlices }),
      );
      if (matchupSlices.length > 0) {
        files.matchups.set(
          championId,
          MatchupFileSchema.parse({ ...header, slices: matchupSlices }),
        );
      }
    }
    return files;
  };
  return { manifest, tiers, championIds, slices: slices.length, championFiles };
}
