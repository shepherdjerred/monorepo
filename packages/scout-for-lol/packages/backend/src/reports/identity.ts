import { LeaguePuuidSchema } from "@scout-for-lol/domain/identity/league-account.ts";
import {
  type DiscordGuildId,
  DiscordAccountIdSchema,
} from "@scout-for-lol/domain/identity/discord.ts";
import { z } from "zod";
import { resolveLakeDir } from "#src/report-lake/paths.ts";
import { withDuckDBConnection } from "#src/reports/duckdb/instance.ts";
import { bindParams } from "#src/reports/duckdb/lake/statement.ts";
import {
  buildIdentityDimensionSource,
  GAME_CREATED_AT_SQL,
  listParam,
  withLakeQueryRetry,
  scalarParam,
  type BoundParam,
  type SqlFragment,
} from "#src/reports/duckdb/lake.ts";
import type { LakePopulation } from "#src/reports/duckdb/lake/population.ts";
import { lookupGuildFuzzyCandidates } from "#src/reports/identity-fuzzy.ts";

/**
 * Who a name refers to, as a set of PUUIDs.
 *
 * Explore filters players by the Riot ID recorded on each match row. That is a
 * display name: it changes when someone renames, and it belongs to one of
 * possibly several accounts the same person plays. Both fan-outs compound —
 * in Beta one player holds five PUUIDs under seven Riot IDs — so a query for
 * one name finds only the slice played under that name, and a name can even
 * belong to somebody else entirely.
 *
 * PUUIDs never change, so resolving to a PUUID set fixes both at once. The
 * resolved PUUIDs stay in the data layer: everything a human reads is the
 * display name on {@link ResolvedIdentity}.
 */

export type ResolvedIdentity = {
  /** What a human should read: the Scout alias if tracked, else a Riot ID. */
  displayName: string;
  /** The data-layer key. Never rendered, never written into query text. */
  puuids: string[];
  /** Every Riot ID these accounts have used, most recent first. */
  riotIds: string[];
  games: number;
  firstSeen: string;
  lastSeen: string;
  matchedBy: "alias" | "riot_id";
  /** Set when this came from a tracked player rather than a raw Riot ID. */
  trackedAlias: string | undefined;
  /** True when a space-separated query matched multiple distinct guild players. */
  multiNameMatch?: boolean | undefined;
};

export const AccountRowSchema = z.object({
  server_id: z.string(),
  puuid: LeaguePuuidSchema,
  player_id: z.union([z.bigint(), z.number()]).transform(Number),
  player_alias: z.string(),
  discord_id: DiscordAccountIdSchema.nullable(),
});

const IdentityRowSchema = z.object({
  puuid: z.string(),
  riot_id: z.string(),
  games: z.union([z.bigint(), z.number()]).transform(Number),
  // Cast to VARCHAR in SQL: DuckDB hands back a DuckDBTimestampValue object,
  // not a string or a Date, and an ISO string is what callers render anyway.
  first_seen: z.string(),
  last_seen: z.string(),
});

export async function runQuery<T>(
  sql: string,
  params: BoundParam[],
  schema: z.ZodType<T>,
  abortSignal?: AbortSignal,
): Promise<T[]> {
  return await withDuckDBConnection(
    async (session) => {
      const rows = await session.run(sql, bindParams(session, params));
      return rows.map((row) => schema.parse(row));
    },
    abortSignal === undefined ? {} : { abortSignal },
  );
}

/**
 * Tracked accounts matching a name, across the servers the asker belongs to.
 *
 * A standalone lookup, deliberately not a join into the facts CTE. The
 * no-accounts-join rule in global scope exists because accounts rows are
 * per `(server_id, puuid)`, so joining fans a player out once per server that
 * tracks them and doubles every aggregate. Reading the dimension on its own
 * fans out nothing — the result is a PUUID set, and a PUUID appears once in it
 * however many servers track it.
 *
 * Scoped to the asker's own servers so this cannot be used to discover who
 * some other server tracks.
 */
/**
 * How a name is compared against the lake.
 *
 * Exact is the reference rule and the default. Prefix exists only for the
 * composer's typeahead; it must never leak into `player('…')` resolution,
 * where a widened match would turn "one person" into "ambiguous".
 */
export type PlayerMatchMode = "exact" | "prefix" | "fuzzy";

/**
 * The `LIKE` escape character, shared by the pattern and the clause.
 *
 * `!` rather than the conventional backslash: SQL lets the caller choose, and
 * a backslash here would have to survive a TypeScript string, a template
 * literal and the SQL parser, which is three chances to end up escaping
 * nothing.
 */
const LIKE_ESCAPE = "!";

/**
 * The SQL comparison for a mode, with the needle escaped for `LIKE`.
 *
 * `%` and `_` in a typed name are literal characters to the reader and
 * wildcards to `LIKE`, so an unescaped `%` would match every tracked player.
 */
function nameComparison(
  column: string,
  needle: string,
  match: PlayerMatchMode,
): { sql: string; value: string } {
  if (match !== "prefix") {
    return { sql: `${column} = ?`, value: needle };
  }
  // The escape character itself has to be escaped, or a name containing it
  // would consume the character after it.
  const escaped = needle.replaceAll(
    new RegExp(`[${LIKE_ESCAPE}%_]`, "gu"),
    (char) => `${LIKE_ESCAPE}${char}`,
  );
  return {
    sql: `${column} LIKE ? ESCAPE '${LIKE_ESCAPE}'`,
    value: `${escaped}%`,
  };
}

async function lookupTrackedAccounts(
  accountsParquet: string | undefined,
  guildIds: DiscordGuildId[],
  options: {
    needle: string;
    match: PlayerMatchMode;
    abortSignal?: AbortSignal | undefined;
  },
): Promise<z.infer<typeof AccountRowSchema>[]> {
  if (accountsParquet === undefined || guildIds.length === 0) return [];
  const { needle, match, abortSignal } = options;
  const playerAlias = nameComparison("lower(player_alias)", needle, match);
  const accountAlias = nameComparison("lower(account_alias)", needle, match);
  return await runQuery(
    // Two hops on purpose. Matching `account_alias` finds one account, but the
    // question is who that account belongs to, so the match is a seed and the
    // person's other accounts come back with it. Without this, searching by an
    // account alias undercounts exactly the multi-account players this exists
    // to handle.
    `WITH scoped AS (
       SELECT * FROM read_parquet(?) WHERE server_id IN (SELECT unnest(?))
     ),
     seed AS (
       SELECT server_id, player_id, discord_id FROM scoped
        WHERE ${playerAlias.sql} OR ${accountAlias.sql}
     )
     SELECT DISTINCT server_id, puuid, player_id, player_alias, discord_id
       FROM scoped
      WHERE (server_id, player_id) IN (SELECT server_id, player_id FROM seed)
         OR (discord_id IS NOT NULL
             AND discord_id IN (SELECT discord_id FROM seed WHERE discord_id IS NOT NULL))`,
    [
      listParam([accountsParquet]),
      listParam(guildIds),
      scalarParam(playerAlias.value),
      scalarParam(accountAlias.value),
    ],
    AccountRowSchema,
    abortSignal,
  );
}

/**
 * Every account belonging to the same tracked people as `puuids`.
 *
 * Two hops: the PUUID identifies a player row, and that player's other
 * accounts come back with it. Restricted to the asker's servers, so this
 * cannot reveal that some other server tracks the account.
 */
async function lookupAccountsByPuuids(
  accountsParquet: string | undefined,
  guildIds: DiscordGuildId[],
  puuids: string[],
  abortSignal?: AbortSignal,
): Promise<z.infer<typeof AccountRowSchema>[]> {
  if (
    accountsParquet === undefined ||
    guildIds.length === 0 ||
    puuids.length === 0
  ) {
    return [];
  }
  return await runQuery(
    `WITH scoped AS (
       SELECT * FROM read_parquet(?) WHERE server_id IN (SELECT unnest(?))
     ),
     seed AS (
       SELECT server_id, player_id, discord_id FROM scoped
        WHERE puuid IN (SELECT unnest(?))
     )
     SELECT DISTINCT server_id, puuid, player_id, player_alias, discord_id
       FROM scoped
      WHERE (server_id, player_id) IN (SELECT server_id, player_id FROM seed)
         -- discord_id is the cross-server key; without this a person tracked
         -- in two servers keeps two player_ids and stays split here, even
         -- though the alias path unions them.
         OR (discord_id IS NOT NULL
             AND discord_id IN (SELECT discord_id FROM seed WHERE discord_id IS NOT NULL))`,
    [listParam([accountsParquet]), listParam(guildIds), listParam(puuids)],
    AccountRowSchema,
    abortSignal,
  );
}

/** Every Riot ID a PUUID set has played under, with counts and bounds. */
async function riotIdHistory(
  source: SqlFragment,
  puuids: string[],
  abortSignal?: AbortSignal,
): Promise<z.infer<typeof IdentityRowSchema>[]> {
  return await runQuery(
    `SELECT puuid,
            concat_ws('#', riot_id_game_name, riot_id_tagline) AS riot_id,
            count(*) AS games,
            CAST(min(${GAME_CREATED_AT_SQL}) AS VARCHAR) AS first_seen,
            CAST(max(${GAME_CREATED_AT_SQL}) AS VARCHAR) AS last_seen
       FROM (${source.sql})
      WHERE puuid IN (SELECT unnest(?))
      GROUP BY 1, 2
      ORDER BY max(${GAME_CREATED_AT_SQL}) DESC`,
    [...source.params, listParam(puuids)],
    IdentityRowSchema,
    abortSignal,
  );
}

/** PUUIDs whose recorded Riot ID matches, either `Name#TAG` or a bare name. */
async function lookupByRiotId(
  source: SqlFragment,
  needle: string,
  match: PlayerMatchMode,
  abortSignal?: AbortSignal,
): Promise<string[]> {
  const full = nameComparison(
    "lower(concat_ws('#', riot_id_game_name, riot_id_tagline))",
    needle,
    match,
  );
  const gameName = nameComparison("lower(riot_id_game_name)", needle, match);
  const rows = await runQuery(
    `SELECT DISTINCT puuid
       FROM (${source.sql})
      WHERE puuid IS NOT NULL AND (${full.sql} OR ${gameName.sql})`,
    [...source.params, scalarParam(full.value), scalarParam(gameName.value)],
    z.object({ puuid: z.string() }),
    abortSignal,
  );
  return rows.map((row) => row.puuid);
}

export function groupAccountsByPerson(
  accounts: z.infer<typeof AccountRowSchema>[],
): z.infer<typeof AccountRowSchema>[][] {
  let groups: z.infer<typeof AccountRowSchema>[][] = [];
  for (const account of accounts) {
    const connected = groups.filter((group) =>
      group.some(
        (existing) =>
          existing.puuid === account.puuid ||
          (existing.discord_id !== null &&
            existing.discord_id === account.discord_id) ||
          (existing.server_id === account.server_id &&
            existing.player_id === account.player_id),
      ),
    );
    groups = [
      ...groups.filter((group) => !connected.includes(group)),
      [...connected.flat(), account],
    ];
  }
  return groups;
}

const GuildAccountFuzzyRowSchema = AccountRowSchema.extend({
  account_alias: z.string().nullable().optional(),
});

type IdentityCandidate = {
  puuids: string[];
  matchedBy: ResolvedIdentity["matchedBy"];
  trackedAlias: string | undefined;
  multiNameMatch?: boolean | undefined;
};

function historyByPuuid(
  rows: z.infer<typeof IdentityRowSchema>[],
): Map<string, z.infer<typeof IdentityRowSchema>[]> {
  const grouped = new Map<string, z.infer<typeof IdentityRowSchema>[]>();
  for (const row of rows) {
    grouped.set(row.puuid, [...(grouped.get(row.puuid) ?? []), row]);
  }
  return grouped;
}

function summarise(
  rows: z.infer<typeof IdentityRowSchema>[],
  matchedBy: ResolvedIdentity["matchedBy"],
  trackedAlias: string | undefined,
  multiNameMatch?: boolean,
): ResolvedIdentity | undefined {
  if (rows.length === 0) return undefined;
  // Each PUUID's history is ordered by the lake query, but a tracked person can
  // span several PUUID partitions. Re-sort the combined rows so the display
  // name, Riot-ID order, and lastSeen all describe the newest account event.
  const ordered = [...rows].sort((left, right) =>
    right.last_seen.localeCompare(left.last_seen),
  );
  const mostRecent = ordered[0];
  if (mostRecent === undefined) return undefined;
  return {
    displayName: trackedAlias ?? mostRecent.riot_id,
    puuids: [...new Set(ordered.map((row) => row.puuid))],
    riotIds: [...new Set(ordered.map((row) => row.riot_id))],
    games: ordered.reduce((total, row) => total + row.games, 0),
    firstSeen:
      ordered
        .map((row) => row.first_seen)
        .sort((left, right) => left.localeCompare(right))[0] ??
      mostRecent.first_seen,
    lastSeen: mostRecent.last_seen,
    matchedBy,
    trackedAlias,
    ...(multiNameMatch === true ? { multiNameMatch: true } : {}),
  };
}

function collectRiotIdCandidates(input: {
  riotIdMatches: readonly string[];
  claimed: Set<string>;
  expandedAccounts: z.infer<typeof AccountRowSchema>[];
}): IdentityCandidate[] {
  const ownerByPuuid = new Map<string, z.infer<typeof AccountRowSchema>[]>();
  for (const group of groupAccountsByPerson(input.expandedAccounts)) {
    for (const account of group) ownerByPuuid.set(account.puuid, group);
  }
  const results: IdentityCandidate[] = [];
  for (const puuid of input.riotIdMatches) {
    // Re-check after each expansion: two matching accounts may belong to the
    // same person, and the first one claims the whole account set.
    if (input.claimed.has(puuid)) continue;
    // A Riot ID that belongs to a tracked account resolves to the whole
    // person, not that one account.
    const owner = ownerByPuuid.get(puuid);
    const candidatePuuids =
      owner === undefined
        ? [puuid]
        : [...new Set(owner.map((account) => account.puuid))];
    for (const claimedPuuid of candidatePuuids) input.claimed.add(claimedPuuid);
    results.push({
      puuids: candidatePuuids,
      matchedBy: owner === undefined ? "riot_id" : "alias",
      trackedAlias: owner?.[0]?.player_alias,
    });
  }
  return results;
}

/**
 * Resolve a name to the people it could mean, best match first.
 *
 * Returns every candidate rather than guessing: "Long" is a tracked player's
 * alias *and* a substring of another player's old Riot ID, and silently
 * picking one is the failure this whole mechanism exists to prevent.
 */
export async function resolvePlayerIdentities(input: {
  query: string;
  /** The asker's Discord servers. Empty means Riot-ID lookup only. */
  guildIds: DiscordGuildId[];
  lakeDir?: string | undefined;
  /** Stops each account and match-history scan when the Explore turn stops. */
  abortSignal?: AbortSignal | undefined;
  /**
   * `exact` is what `player('…')` needs: a reference either names one person
   * or it is ambiguous, and a prefix would silently widen that. `prefix` is
   * for a typeahead, where the whole point is answering before the reader has
   * finished typing. It defaults to `exact` so a caller has to ask for the
   * looser rule.
   */
  match?: PlayerMatchMode | undefined;
  /**
   * `all` also matches Riot IDs seen only in the participant crawl, for a
   * global question about a player Scout does not track. Default `tracked`.
   */
  population?: LakePopulation | undefined;
}): Promise<ResolvedIdentity[]> {
  const needle = input.query.trim().toLowerCase();
  if (needle.length === 0) return [];
  const match = input.match ?? "exact";

  return await withLakeQueryRetry(
    input.lakeDir ?? resolveLakeDir(),
    async (files) => {
      const source = buildIdentityDimensionSource(
        files,
        { sql: "TRUE", params: [] },
        { population: input.population },
      );
      if (source === undefined) return [];

      // Tracked players first: an alias is an intentional label a server chose,
      // so it outranks an incidental Riot ID collision.
      const accounts = await lookupTrackedAccounts(
        files.accountsParquet,
        input.guildIds,
        { needle, match, abortSignal: input.abortSignal },
      );
      const candidates: IdentityCandidate[] = groupAccountsByPerson(
        accounts,
      ).map((group) => ({
        puuids: [...new Set(group.map((account) => account.puuid))],
        matchedBy: "alias",
        trackedAlias: group[0]?.player_alias,
      }));

      const claimed = new Set(
        candidates.flatMap((candidate) => candidate.puuids),
      );
      const riotIdMatches = await lookupByRiotId(
        source,
        needle,
        match,
        input.abortSignal,
      );
      const expandedAccounts = await lookupAccountsByPuuids(
        files.accountsParquet,
        input.guildIds,
        riotIdMatches.filter((puuid) => !claimed.has(puuid)),
        input.abortSignal,
      );
      candidates.push(
        ...collectRiotIdCandidates({
          riotIdMatches,
          claimed,
          expandedAccounts,
        }),
      );

      const resolvedCandidates =
        match === "fuzzy" && candidates.length === 0
          ? await lookupGuildFuzzyCandidates({
              query: input.query,
              accountsParquet: files.accountsParquet,
              guildIds: input.guildIds,
              source,
              abortSignal: input.abortSignal,
              runQuery,
              accountSchema: GuildAccountFuzzyRowSchema,
              groupByPerson: (rows) =>
                groupAccountsByPerson(
                  rows.map((row) => AccountRowSchema.parse(row)),
                ),
            })
          : candidates;

      if (resolvedCandidates.length === 0) return [];
      const history = historyByPuuid(
        await riotIdHistory(
          source,
          [
            ...new Set(
              resolvedCandidates.flatMap((candidate) => candidate.puuids),
            ),
          ],
          input.abortSignal,
        ),
      );
      return resolvedCandidates.flatMap((candidate) => {
        const identity = summarise(
          candidate.puuids.flatMap((puuid) => history.get(puuid) ?? []),
          candidate.matchedBy,
          candidate.trackedAlias,
          candidate.multiNameMatch,
        );
        return identity === undefined ? [] : [identity];
      });
    },
  );
}

/**
 * The PUUIDs each `player('…')` reference resolves to, keyed by its index in
 * `plan.playerRefs` — a plan may hold several references, and each predicate
 * node names the one it meant.
 *
 * Unresolvable names throw rather than returning an empty set: an empty
 * `puuid IN ()` silently answers "no games", which is indistinguishable from a
 * real zero and is exactly the kind of confidently-wrong answer this change
 * exists to stop.
 */
export async function resolvePlayerRefPuuids(input: {
  playerRefs: string[];
  guildIds: DiscordGuildId[];
  /** False when the caller has no asker, e.g. a scheduled report. */
  aliasScopeAvailable?: boolean;
  lakeDir?: string | undefined;
  abortSignal?: AbortSignal | undefined;
  population?: LakePopulation | undefined;
}): Promise<Map<number, string[]>> {
  const byIndex = new Map<number, string[]>();
  for (const [index, ref] of input.playerRefs.entries()) {
    const identities = await resolvePlayerIdentities({
      query: ref,
      guildIds: input.guildIds,
      lakeDir: input.lakeDir,
      abortSignal: input.abortSignal,
      population: input.population,
    });
    if (identities.length === 0) {
      throw new Error(
        input.aliasScopeAvailable === false
          ? `"${ref}" did not match a Riot ID, and Scout aliases cannot be resolved here — a scheduled report has no asker whose servers would scope them. Use a full Riot ID.`
          : `No player matches "${ref}". Call resolve_player to find the right name.`,
      );
    }
    if (identities.length > 1) {
      const names = identities
        .map((identity) => identity.displayName)
        .join(", ");
      throw new Error(
        `"${ref}" matches more than one player (${names}). Use the exact Riot ID of the one you mean.`,
      );
    }
    byIndex.set(index, [...new Set(identities[0]?.puuids)]);
  }
  return byIndex;
}
