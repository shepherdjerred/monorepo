import type { DiscordGuildId } from "@scout-for-lol/domain/identity/discord.ts";
import type { LakePopulation } from "#src/reports/duckdb/lake/population.ts";
import type { ScopedAccount } from "#src/reports/duckdb/scope.ts";
import { resolvePlayerIdentities } from "#src/reports/identity.ts";

/** Whether a name is this account's Riot ID, in full or without its tag. */
function isRiotIdOf(account: ScopedAccount, name: string): boolean {
  const riotId = account.riotId.toLowerCase();
  const needle = name.trim().toLowerCase();
  return riotId === needle || riotId.split("#")[0] === needle;
}

/**
 * Every account of the one person whose accounts in the scope are `named`;
 * `undefined` when none are, or they are several people's.
 */
function accountsOfNamedPerson(
  accounts: readonly ScopedAccount[],
  named: (account: ScopedAccount) => boolean,
): string[] | undefined {
  const people = new Set(
    accounts.filter((account) => named(account)).map(({ person }) => person),
  );
  if (people.size !== 1) return undefined;
  return accounts
    .filter((account) => people.has(account.person))
    .map((account) => account.puuid);
}

type PlayerRefInput = {
  guildIds: DiscordGuildId[];
  /** False when the caller has no asker, e.g. a scheduled report. */
  aliasScopeAvailable?: boolean;
  /**
   * Only players those servers follow count. A server's query joins its own
   * accounts, so a name that means anyone else would answer "no games".
   */
  trackedOnly?: boolean;
  /**
   * The accounts of an `accounts` scope. No server links them, so this is what
   * lets a name cover all of its person's accounts there too.
   */
  scopedAccounts?: readonly ScopedAccount[];
  lakeDir?: string | undefined;
  abortSignal?: AbortSignal | undefined;
  population?: LakePopulation | undefined;
};

/** The PUUIDs of the one person a name means; throws when it is not one. */
async function resolvePlayerRef(
  input: PlayerRefInput,
  ref: string,
): Promise<string[]> {
  const scoped = input.scopedAccounts ?? [];
  // The scope's own names first: the lake only knows a name once a game was
  // played under it, and a stranger may have played under the same one.
  const current = accountsOfNamedPerson(scoped, (account) =>
    isRiotIdOf(account, ref),
  );
  if (current !== undefined) return current;
  const found = await resolvePlayerIdentities({
    query: ref,
    guildIds: input.guildIds,
    lakeDir: input.lakeDir,
    abortSignal: input.abortSignal,
    population: input.population,
  });
  const earlier = accountsOfNamedPerson(scoped, ({ puuid }) =>
    found.some((identity) => identity.puuids.includes(puuid)),
  );
  if (earlier !== undefined) return earlier;
  const identities =
    input.trackedOnly === true
      ? found.filter((identity) => identity.trackedAlias !== undefined)
      : found;
  if (identities.length === 0 && found.length > 0) {
    throw new Error(
      `"${ref}" is not a player Scout follows here. Name one it does, or add their account to the server.`,
    );
  }
  if (identities.length === 0) {
    throw new Error(
      input.aliasScopeAvailable === false
        ? `"${ref}" did not match a Riot ID, and Scout aliases cannot be resolved here — a scheduled report has no asker whose servers would scope them. Use a full Riot ID.`
        : `No player matches "${ref}". Call resolve_player to find the right name.`,
    );
  }
  if (identities.length > 1) {
    const names = identities.map((identity) => identity.displayName).join(", ");
    throw new Error(
      `"${ref}" matches more than one player (${names}). Use the exact Riot ID of the one you mean.`,
    );
  }
  return [...new Set(identities[0]?.puuids)];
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
export async function resolvePlayerRefPuuids(
  input: PlayerRefInput & { playerRefs: string[] },
): Promise<Map<number, string[]>> {
  const byIndex = new Map<number, string[]>();
  for (const [index, ref] of input.playerRefs.entries()) {
    byIndex.set(index, await resolvePlayerRef(input, ref));
  }
  return byIndex;
}
