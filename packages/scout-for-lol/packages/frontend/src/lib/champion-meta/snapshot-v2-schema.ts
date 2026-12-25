import { z } from "zod";
import {
  MatchupFileSchema,
  MatchupSliceSchema,
  MetaContextSchema,
  MetaRoleSchema,
  MetaTierGradeSchema,
  RateSchema,
  type MetaContext,
  type MetaRole,
} from "@scout-for-lol/data/meta/meta-serving.ts";
import { ChampionSliceSchema, championSlug } from "./snapshot.ts";

/**
 * The committed champion-meta snapshot, version 2: the same numbers as the
 * single-file snapshot, split into one file per champion.
 *
 * ```
 * champion-meta/index.json              every champion and role, with its headline
 * champion-meta/champions/<slug>.json   one champion: slices and its record against each opponent per role
 * ```
 *
 * A champion page reads its one champion file and the index page the index. A
 * matchup page (`/champions/<slug>/<role>/vs/<opponent>/`) is put together from
 * the two champions' files. There is no file per matchup: that count grows with
 * the crawl, every file changes weekly, and a pull request carries at most
 * 3,000. Every file names the build it was made from, the index names the
 * rank bracket, patch and queue, and every figure keeps the game count and
 * interval the meta API served. Lane figures carry their own game count, and
 * `source.lane` states the real window they cover.
 *
 * `meta/v1` consumers keep reading the single-file snapshot until the public
 * pages switch to this one.
 */

export const CHAMPION_META_SNAPSHOT_V2_VERSION = 2;

export const ChampionRefSchema = z.object({
  id: z.number().int(),
  name: z.string().min(1),
  slug: z.string().min(1),
});
export type ChampionRef = z.infer<typeof ChampionRefSchema>;

const OpponentEntrySchema = MatchupSliceSchema.shape.opponents.element;

/** One side's record in a matchup: games, wins, interval, spell pairs and lane. */
export const MatchupRecordSchema = OpponentEntrySchema.omit({
  championId: true,
  championName: true,
});
export type MatchupRecord = z.infer<typeof MatchupRecordSchema>;

export const SliceHeadlineSchema = z.object({
  games: z.number().int(),
  winRate: RateSchema,
  tier: MetaTierGradeSchema,
});
export type SliceHeadline = z.infer<typeof SliceHeadlineSchema>;

export const SnapshotSourceSchema = z.object({
  buildId: z.string(),
  generatedAt: z.iso.datetime(),
  firstDay: z.string(),
  lastDay: z.string(),
  minSliceGames: z.number().int(),
  minMatchupGames: z.number().int(),
  /** The ingest days with lane data; null when no retained day has any. */
  lane: z
    .object({
      firstDay: z.string(),
      lastDay: z.string(),
      days: z.number().int(),
    })
    .nullable(),
});

export const SnapshotIndexSchema = z.object({
  schemaVersion: z.literal(CHAMPION_META_SNAPSHOT_V2_VERSION),
  /** Where the numbers came from; null while the API has published nothing. */
  source: SnapshotSourceSchema.nullable(),
  /** The patch, queue and rank bracket every file was made at. */
  context: MetaContextSchema.nullable(),
  caveats: z.array(z.string()),
  champions: z.array(
    ChampionRefSchema.extend({
      roles: z
        .array(
          z.object({
            role: MetaRoleSchema,
            ...SliceHeadlineSchema.shape,
            pickRate: RateSchema,
            banRate: RateSchema,
            /** Listed opponents, one matchup page each. */
            opponents: z.number().int(),
          }),
        )
        .min(1),
    }),
  ),
});
export type SnapshotIndex = z.infer<typeof SnapshotIndexSchema>;

/** One opponent, with the champion's own record against it. */
const ListedOpponentSchema = ChampionRefSchema.extend(
  MatchupRecordSchema.shape,
);

export const SnapshotChampionSchema = ChampionRefSchema.extend({
  schemaVersion: z.literal(CHAMPION_META_SNAPSHOT_V2_VERSION),
  buildId: z.string(),
  context: MetaContextSchema,
  slices: z.array(ChampionSliceSchema).min(1),
  /** Every listed opponent per role, most played first. */
  matchups: z.array(
    z.object({
      role: MetaRoleSchema,
      opponents: z.array(ListedOpponentSchema),
    }),
  ),
});
export type SnapshotChampion = z.infer<typeof SnapshotChampionSchema>;

type MatchupSide = ChampionRef & {
  /** The champion's slice in this role, when it met the slice floor. */
  slice: SliceHeadline | null;
};

/** One matchup from one champion's side; `matchupOf` builds it from the champion files. */
export type SnapshotMatchup = {
  buildId: string;
  context: MetaContext & { role: MetaRole };
  champion: MatchupSide & { record: MatchupRecord };
  /** The opponent's own record in the same matchup; null when it is not listed from their side. */
  opponent: MatchupSide & { record: MatchupRecord | null };
};

/** The meta API's `matchups/:id` answer: every opponent of one champion, per role. */
export const MatchupsResponseSchema = MatchupFileSchema.extend({
  context: MetaContextSchema,
});
export type MatchupsResponse = z.infer<typeof MatchupsResponseSchema>;

export type SnapshotV2 = {
  index: SnapshotIndex;
  /** Keyed by file path, e.g. `champions/ahri.json`. */
  champions: Map<string, SnapshotChampion>;
};

export const SNAPSHOT_V2_INDEX_PATH = "index.json";

export function championFile(slug: string): string {
  return `champions/${slug}.json`;
}

/** A champion's file slug; a name with no slug is a broken contract. */
export function slugOf(name: string): string {
  const slug = championSlug(name);
  if (slug === "") throw new Error(`Champion name ${name} has no slug`);
  return slug;
}

export const EMPTY_SNAPSHOT_V2: SnapshotV2 = {
  index: {
    schemaVersion: CHAMPION_META_SNAPSHOT_V2_VERSION,
    source: null,
    context: null,
    caveats: [],
    champions: [],
  },
  champions: new Map(),
};
