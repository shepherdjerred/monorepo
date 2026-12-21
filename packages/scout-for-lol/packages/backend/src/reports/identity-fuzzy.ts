import type { DiscordGuildId } from "@scout-for-lol/domain/identity/discord.ts";
import type { LeaguePuuid } from "@scout-for-lol/domain/identity/league-account.ts";
import { z } from "zod";
import {
  listParam,
  type BoundParam,
  type SqlFragment,
} from "#src/reports/duckdb/lake.ts";

/**
 * Guild-scoped fuzzy and multi-name player matching, used only as a fallback
 * when exact alias / Riot ID resolution finds zero matches.
 */

/**
 * Normalize a player query or tracked name for accent- and case-insensitive
 * matching: NFD decompose, strip diacritics, lowercase, collapse whitespace.
 */
export function foldPlayerQuery(value: string): string {
  return value
    .normalize("NFD")
    .replaceAll(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replaceAll(/\s+/gu, " ")
    .trim();
}

function compactFolded(value: string): string {
  return value.replaceAll(/\s+/gu, "");
}

/** Standard Levenshtein edit distance between two short strings. */
export function levenshteinDistance(left: string, right: string): number {
  if (left === right) return 0;
  if (left.length === 0) return right.length;
  if (right.length === 0) return left.length;
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i++) {
    const current = [i];
    const leftChar = left.codePointAt(i - 1);
    for (let j = 1; j <= right.length; j++) {
      const cost = leftChar === right.codePointAt(j - 1) ? 0 : 1;
      const deletion = (previous[j] ?? 0) + 1;
      const insertion = (current[j - 1] ?? 0) + 1;
      const substitution = (previous[j - 1] ?? 0) + cost;
      current.push(Math.min(deletion, insertion, substitution));
    }
    previous = current;
  }
  return previous[right.length] ?? 0;
}

function maxFuzzyDistance(length: number): number {
  if (length < 3) return 0;
  if (length <= 5) return 1;
  if (length <= 9) return 2;
  return Math.min(3, Math.floor(length * 0.25));
}

export type FuzzyGuildPerson = {
  readonly key: string;
  readonly trackedAlias: string;
  readonly puuids: readonly string[];
  readonly names: readonly string[];
};

const MULTI_NAME_CONNECTORS = new Set(["and", "vs", "with", "or"]);

function bestPersonDistance(
  foldedQuery: string,
  compactQuery: string,
  person: FuzzyGuildPerson,
): number {
  let best = Number.POSITIVE_INFINITY;
  for (const rawName of person.names) {
    const foldedName = foldPlayerQuery(rawName);
    if (foldedName.length === 0) continue;
    const d1 = levenshteinDistance(foldedQuery, foldedName);
    const d2 = levenshteinDistance(compactQuery, compactFolded(foldedName));
    best = Math.min(best, d1, d2);
  }
  return best;
}

function matchByLevenshtein(
  folded: string,
  compact: string,
  people: readonly FuzzyGuildPerson[],
): FuzzyGuildPerson[] {
  const limit = maxFuzzyDistance(compact.length);
  const scored = people
    .map((person) => ({
      person,
      distance: bestPersonDistance(folded, compact, person),
    }))
    .filter((entry) => entry.distance <= limit);
  if (scored.length === 0) return [];
  const best = Math.min(...scored.map((entry) => entry.distance));
  return scored
    .filter((entry) => entry.distance === best)
    .map((entry) => entry.person);
}

function matchSingleToken(
  token: string,
  people: readonly FuzzyGuildPerson[],
): FuzzyGuildPerson[] {
  const compact = compactFolded(token);
  const exact = people.filter((person) =>
    person.names.some((name) => {
      const foldedName = foldPlayerQuery(name);
      return (
        foldedName === token ||
        (compact.length >= 3 && compactFolded(foldedName) === compact)
      );
    }),
  );
  if (exact.length > 0) return exact;
  if (compact.length < 3) return [];

  const substring = people.filter((person) =>
    person.names.some((name) => {
      const foldedName = foldPlayerQuery(name);
      return (
        foldedName.includes(token) ||
        compactFolded(foldedName).includes(compact)
      );
    }),
  );
  if (substring.length === 1) return substring;

  return matchByLevenshtein(token, compact, people);
}

function matchMultiNameTokens(
  tokens: readonly string[],
  people: readonly FuzzyGuildPerson[],
): FuzzyGuildPerson[] | null {
  if (tokens.length < 2) return null;
  const matchedByKey = new Map<string, FuzzyGuildPerson>();
  for (const token of tokens) {
    const tokenMatches = matchSingleToken(token, people);
    if (tokenMatches.length !== 1 || tokenMatches[0] === undefined) return null;
    matchedByKey.set(tokenMatches[0].key, tokenMatches[0]);
  }
  return matchedByKey.size >= 2 ? [...matchedByKey.values()] : null;
}

function matchesSubstring(
  folded: string,
  compact: string,
  tokens: readonly string[],
  person: FuzzyGuildPerson,
): boolean {
  return person.names.some((name) => {
    const foldedName = foldPlayerQuery(name);
    const compactName = compactFolded(foldedName);
    if (
      foldedName.includes(folded) ||
      compactName.includes(compact) ||
      (compactName.length >= 3 && compact.includes(compactName))
    ) {
      return true;
    }
    return (
      tokens.length >= 2 &&
      tokens.every((token) => token.length >= 2 && foldedName.includes(token))
    );
  });
}

/**
 * Guild-scoped fuzzy and multi-name matcher run only when exact resolution
 * finds zero matches.
 */
export function fuzzyMatchGuildPeople(
  query: string,
  people: readonly FuzzyGuildPerson[],
): { readonly matches: FuzzyGuildPerson[]; readonly multiName: boolean } {
  const folded = foldPlayerQuery(query);
  const compact = compactFolded(folded);
  if (folded.length === 0 || people.length === 0) {
    return { matches: [], multiName: false };
  }

  // 1. Exact accent-folded / spaceless match.
  const exact = people.filter((person) =>
    person.names.some((name) => {
      const foldedName = foldPlayerQuery(name);
      return (
        foldedName === folded ||
        (compact.length >= 3 && compactFolded(foldedName) === compact)
      );
    }),
  );
  if (exact.length > 0) return { matches: exact, multiName: false };

  // 2. Space/comma-separated multi-name mention (e.g. "ertu sabri").
  const tokens = folded
    .replaceAll(/[,/&+]+/gu, " ")
    .split(/\s+/u)
    .filter((token) => token.length > 0 && !MULTI_NAME_CONNECTORS.has(token));
  const multi = matchMultiNameTokens(tokens, people);
  if (multi !== null) return { matches: multi, multiName: true };

  if (compact.length < 3) return { matches: [], multiName: false };

  // 3. Substring / all-tokens-contained match against tracked names.
  const substring = people.filter((person) =>
    matchesSubstring(folded, compact, tokens, person),
  );
  if (substring.length > 0) return { matches: substring, multiName: false };

  // 4. Levenshtein-close match (best edit-distance tier within threshold).
  return {
    matches: matchByLevenshtein(folded, compact, people),
    multiName: false,
  };
}

export type FuzzyAccountRow = {
  server_id: string;
  puuid: LeaguePuuid;
  player_id: number;
  player_alias: string;
  account_alias?: string | null | undefined;
  discord_id: string | null;
};

export async function lookupGuildFuzzyCandidates(input: {
  query: string;
  accountsParquet: string | undefined;
  guildIds: DiscordGuildId[];
  source: SqlFragment;
  abortSignal?: AbortSignal | undefined;
  runQuery: <T>(
    sql: string,
    params: BoundParam[],
    schema: z.ZodType<T>,
    abortSignal?: AbortSignal,
  ) => Promise<T[]>;
  accountSchema: z.ZodType<FuzzyAccountRow>;
  groupByPerson: (accounts: FuzzyAccountRow[]) => FuzzyAccountRow[][];
}): Promise<
  {
    puuids: string[];
    matchedBy: "alias";
    trackedAlias: string | undefined;
    multiNameMatch?: boolean | undefined;
  }[]
> {
  if (input.accountsParquet === undefined || input.guildIds.length === 0) {
    return [];
  }
  const guildAccounts = await input.runQuery(
    `SELECT DISTINCT server_id, puuid, player_id, player_alias, account_alias, discord_id
       FROM read_parquet(?)
      WHERE server_id IN (SELECT unnest(?))`,
    [listParam([input.accountsParquet]), listParam(input.guildIds)],
    input.accountSchema,
    input.abortSignal,
  );
  if (guildAccounts.length === 0) return [];
  const allGuildPuuids = [
    ...new Set(guildAccounts.map((account) => account.puuid)),
  ];
  const gameRows = await input.runQuery(
    `SELECT DISTINCT puuid, riot_id_game_name
       FROM (${input.source.sql})
      WHERE puuid IN (SELECT unnest(?)) AND riot_id_game_name IS NOT NULL`,
    [...input.source.params, listParam(allGuildPuuids)],
    z.object({ puuid: z.string(), riot_id_game_name: z.string() }),
    input.abortSignal,
  );
  const gameNamesByPuuid = new Map<string, string[]>();
  for (const row of gameRows) {
    gameNamesByPuuid.set(row.puuid, [
      ...(gameNamesByPuuid.get(row.puuid) ?? []),
      row.riot_id_game_name,
    ]);
  }
  const accountAliasesByPuuid = new Map<string, string[]>();
  for (const account of guildAccounts) {
    if (account.account_alias != null) {
      accountAliasesByPuuid.set(account.puuid, [
        ...(accountAliasesByPuuid.get(account.puuid) ?? []),
        account.account_alias,
      ]);
    }
  }
  const people: FuzzyGuildPerson[] = input
    .groupByPerson(guildAccounts)
    .map((group, index) => {
      const puuids = [...new Set(group.map((account) => account.puuid))];
      const trackedAlias = group[0]?.player_alias ?? "";
      const names = [
        ...new Set([
          ...group.map((account) => account.player_alias),
          ...puuids.flatMap((puuid) => accountAliasesByPuuid.get(puuid) ?? []),
          ...puuids.flatMap((puuid) => gameNamesByPuuid.get(puuid) ?? []),
        ]),
      ];
      return {
        key: `${index.toString()}:${trackedAlias}`,
        trackedAlias,
        puuids,
        names,
      };
    });
  const fuzzy = fuzzyMatchGuildPeople(input.query, people);
  return fuzzy.matches.map((matched) => ({
    puuids: [...matched.puuids],
    matchedBy: "alias" as const,
    trackedAlias: matched.trackedAlias,
    ...(fuzzy.multiName ? { multiNameMatch: true } : {}),
  }));
}
