import {
  MetaRoleSchema,
  type MetaContext,
  type MetaManifest,
  type MetaRole,
} from "@scout-for-lol/data/meta/meta-serving.ts";
import {
  championFile,
  EMPTY_SNAPSHOT_V2,
  slugOf,
  CHAMPION_META_SNAPSHOT_V2_VERSION,
  type ChampionRef,
  type MatchupRecord,
  type MatchupsResponse,
  type SliceHeadline,
  type SnapshotChampion,
  type SnapshotIndex,
  type SnapshotMatchup,
  type SnapshotV2,
} from "./snapshot-v2-schema.ts";
import type { ChampionResponse, ChampionSlice } from "./snapshot.ts";

/**
 * Split the meta API's answers into the snapshot v2 files. Pure: the fetching
 * is `refresh.ts`, the bytes are `snapshot-v2-files.ts`.
 *
 * Every figure is copied as the API served it, interval and game count
 * included; nothing here re-derives a rate or relaxes a floor.
 */

export type MetaSource = {
  manifest: MetaManifest;
  /** One response per champion with at least one slice, as `GET champions/:id`. */
  champions: readonly ChampionResponse[];
  /** One response per champion with listed matchups, as `GET matchups/:id`. */
  matchups: ReadonlyMap<number, MatchupsResponse>;
};

const ROLE_ORDER: readonly MetaRole[] = MetaRoleSchema.options;

function headlineOf(slice: ChampionSlice): SliceHeadline {
  return {
    games: slice.sample.games,
    winRate: slice.winRate,
    tier: slice.tier,
  };
}

function byRole(left: { role: MetaRole }, right: { role: MetaRole }): number {
  return ROLE_ORDER.indexOf(left.role) - ROLE_ORDER.indexOf(right.role);
}

function refOf(id: number, name: string): ChampionRef {
  return { id, name, slug: slugOf(name) };
}

function snapshotContext(manifest: MetaManifest): MetaContext {
  const { defaults } = manifest;
  if (defaults === null) throw new Error("A snapshot needs a default context");
  const queue = manifest.queues.find((entry) => entry.id === defaults.queueId);
  if (queue === undefined) {
    throw new Error(`Manifest has no queue ${defaults.queueId.toString()}`);
  }
  return {
    patch: defaults.patch,
    queueId: defaults.queueId,
    queue: queue.label,
    bracket: defaults.bracket,
  };
}

function assertContext(
  actual: MetaContext,
  wanted: MetaContext,
  what: string,
): void {
  if (
    actual.patch !== wanted.patch ||
    actual.queueId !== wanted.queueId ||
    actual.bracket !== wanted.bracket
  ) {
    throw new Error(
      `${what} is at patch ${actual.patch}, queue ${actual.queueId.toString()}, bracket ${actual.bracket}, not the snapshot's ${wanted.patch}, ${wanted.queueId.toString()}, ${wanted.bracket}`,
    );
  }
}

function championFileOf(
  response: ChampionResponse,
  matchups: MatchupsResponse | undefined,
  context: MetaContext,
): SnapshotChampion {
  for (const slice of response.slices) {
    assertContext(
      slice.context,
      context,
      `Champion ${response.championName} ${slice.context.role}`,
    );
  }
  return {
    schemaVersion: CHAMPION_META_SNAPSHOT_V2_VERSION,
    buildId: response.buildId,
    ...refOf(response.championId, response.championName),
    context,
    slices: response.slices.toSorted((a, b) =>
      byRole({ role: a.context.role }, { role: b.context.role }),
    ),
    matchups: (matchups?.slices ?? [])
      .map((slice) => ({
        role: slice.context.role,
        opponents: slice.opponents.map((opponent) => ({
          ...refOf(opponent.championId, opponent.championName),
          ...recordOf(opponent),
        })),
      }))
      .toSorted(byRole),
  };
}

function indexOf(
  source: MetaSource,
  champions: readonly SnapshotChampion[],
  context: MetaContext,
): SnapshotIndex {
  const { manifest } = source;
  return {
    schemaVersion: CHAMPION_META_SNAPSHOT_V2_VERSION,
    source: {
      buildId: manifest.buildId,
      generatedAt: manifest.generatedAt,
      firstDay: manifest.source.firstDay,
      lastDay: manifest.source.lastDay,
      minSliceGames: manifest.thresholds.minSliceGames,
      minMatchupGames: manifest.thresholds.minMatchupGames,
      lane: manifest.lane ?? null,
    },
    context,
    caveats: manifest.caveats,
    champions: champions.map((champion) => ({
      id: champion.id,
      name: champion.name,
      slug: champion.slug,
      roles: champion.slices
        .toSorted(
          (left, right) =>
            right.sample.games - left.sample.games ||
            byRole({ role: left.context.role }, { role: right.context.role }),
        )
        .map((slice) => ({
          role: slice.context.role,
          ...headlineOf(slice),
          pickRate: slice.pickRate,
          banRate: slice.banRate,
          opponents:
            champion.matchups.find((entry) => entry.role === slice.context.role)
              ?.opponents.length ?? 0,
        })),
    })),
  };
}

function recordOf(entry: MatchupRecord): MatchupRecord {
  return {
    games: entry.games,
    wins: entry.wins,
    winRate: entry.winRate,
    ...(entry.spells === undefined ? {} : { spells: entry.spells }),
    ...(entry.lane === undefined ? {} : { lane: entry.lane }),
  };
}

/** One champion's side: its slice in the role and its record against the other. */
function sideOf(
  champion: SnapshotChampion | undefined,
  role: MetaRole,
  againstSlug: string,
): { slice: SliceHeadline | null; record: MatchupRecord | null } {
  const slice = champion?.slices.find((entry) => entry.context.role === role);
  const listed = champion?.matchups
    .find((group) => group.role === role)
    ?.opponents.find((entry) => entry.slug === againstSlug);
  return {
    slice: slice === undefined ? null : headlineOf(slice),
    record: listed === undefined ? null : recordOf(listed),
  };
}

/**
 * One matchup from `champion`'s side. `opponent` is the opponent's own file,
 * undefined when it has none. A matchup `champion` does not list throws.
 */
export function matchupOf(
  champion: SnapshotChampion,
  opponent: SnapshotChampion | undefined,
  role: MetaRole,
  opponentSlug: string,
): SnapshotMatchup {
  const listed = champion.matchups
    .find((group) => group.role === role)
    ?.opponents.find((entry) => entry.slug === opponentSlug);
  if (listed === undefined) {
    throw new Error(
      `Champion ${champion.slug} lists no ${role} matchup against ${opponentSlug}`,
    );
  }
  const { slice } = sideOf(champion, role, opponentSlug);
  return {
    buildId: champion.buildId,
    context: { ...champion.context, role },
    champion: {
      id: champion.id,
      name: champion.name,
      slug: champion.slug,
      slice,
      record: recordOf(listed),
    },
    opponent: {
      id: listed.id,
      name: listed.name,
      slug: listed.slug,
      ...sideOf(opponent, role, champion.slug),
    },
  };
}

/** Matchups for a champion with no slice, or at another context, are a broken answer. */
function assertMatchups(source: MetaSource, context: MetaContext): void {
  const names = new Map(
    source.champions.map((entry) => [entry.championId, entry.championName]),
  );
  for (const [championId, response] of source.matchups) {
    const name = names.get(championId);
    if (name === undefined) {
      throw new Error(
        `Matchups for champion ${championId.toString()}, which has no slice`,
      );
    }
    for (const slice of response.slices) {
      const { role } = slice.context;
      assertContext(slice.context, context, `Matchups of ${name} ${role}`);
      const slugs = slice.opponents.map((entry) => slugOf(entry.championName));
      if (new Set(slugs).size !== slugs.length) {
        throw new Error(`Two ${role} matchups of ${name} share an opponent`);
      }
    }
  }
}

export function buildSnapshotV2(source: MetaSource): SnapshotV2 {
  if (source.manifest.defaults === null || source.champions.length === 0) {
    return EMPTY_SNAPSHOT_V2;
  }
  const context = snapshotContext(source.manifest);
  assertMatchups(source, context);
  const champions = source.champions
    .map((response) =>
      championFileOf(
        response,
        source.matchups.get(response.championId),
        context,
      ),
    )
    .toSorted((left, right) => left.slug.localeCompare(right.slug));
  const championFiles = new Map<string, SnapshotChampion>();
  for (const champion of champions) {
    const path = championFile(champion.slug);
    if (championFiles.has(path)) throw new Error(`Two champions write ${path}`);
    championFiles.set(path, champion);
  }
  return {
    index: indexOf(source, champions, context),
    champions: championFiles,
  };
}
