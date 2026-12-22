import {
  DARE_MAX_ELIGIBLE_GAMES,
  DareTargetBindingSchema,
  type DiscordGuildId,
} from "@scout-for-lol/data";
import type { PollableRiotAccount } from "#src/database/tenancy/scope.ts";
import { shouldCheckPlayer } from "#src/utils/polling-intervals.ts";

function puuidOf(account: PollableRiotAccount): string {
  return account.puuid;
}

function checkedAtValue(account: PollableRiotAccount): number {
  return account.lastCheckedAt?.getTime() ?? Number.NEGATIVE_INFINITY;
}

export function matchHistoryReadCount(requiredForActiveDare: boolean): number {
  return requiredForActiveDare ? DARE_MAX_ELIGIBLE_GAMES : 5;
}

function uniquePollAccounts(
  accounts: readonly PollableRiotAccount[],
): PollableRiotAccount[] {
  const byPuuid = new Map<string, PollableRiotAccount>();
  for (const account of accounts) {
    const puuid = puuidOf(account);
    const previous = byPuuid.get(puuid);
    if (previous === undefined) {
      byPuuid.set(puuid, account);
      continue;
    }
    const mergedServerIds = [
      ...new Set([...previous.serverIds, ...account.serverIds]),
    ].toSorted((left, right) => left.localeCompare(right));
    const preferred =
      checkedAtValue(account) < checkedAtValue(previous) ? account : previous;
    byPuuid.set(puuid, { ...preferred, serverIds: mergedServerIds });
  }
  return [...byPuuid.values()];
}

export function activeDareTargetPuuids(
  targets: readonly { accounts: string }[],
): Set<string> {
  const result = new Set<string>();
  for (const target of targets) {
    const accounts = DareTargetBindingSchema.shape.accounts.parse(
      JSON.parse(target.accounts),
    );
    for (const account of accounts) result.add(account.puuid);
  }
  return result;
}

/**
 * Determine which required Dare target PUUIDs are no longer tracked.
 *
 * When `serverId` is provided, availability is evaluated strictly within that
 * Discord guild (`account.serverIds.includes(serverId)`) so untracking a target
 * in Guild A voids Guild A's Dare even if Guild B still tracks the same PUUID.
 */
export function unavailableRequiredPuuids(input: {
  accounts: readonly PollableRiotAccount[];
  requiredPuuids: ReadonlySet<string>;
  serverId?: DiscordGuildId | undefined;
}): string[] {
  const unique = uniquePollAccounts(input.accounts);
  const availablePuuids = new Set(
    unique
      .filter((account) =>
        input.serverId === undefined
          ? true
          : account.serverIds.includes(input.serverId),
      )
      .map((account) => puuidOf(account)),
  );
  return [...input.requiredPuuids]
    .filter((puuid) => !availablePuuids.has(puuid))
    .toSorted((left, right) => left.localeCompare(right));
}

export function selectMatchPollAccounts(input: {
  accounts: readonly PollableRiotAccount[];
  requiredPuuids: ReadonlySet<string>;
  currentTime: Date;
  ordinaryLimit: number;
}): PollableRiotAccount[] {
  const accounts = uniquePollAccounts(input.accounts);
  const required = accounts
    .filter((account) => input.requiredPuuids.has(puuidOf(account)))
    .toSorted((left, right) => puuidOf(left).localeCompare(puuidOf(right)));
  const ordinary = accounts
    .filter(
      (account) =>
        !input.requiredPuuids.has(puuidOf(account)) &&
        shouldCheckPlayer(
          account.lastMatchTime,
          account.lastCheckedAt,
          input.currentTime,
        ),
    )
    .toSorted(
      (left, right) =>
        checkedAtValue(left) - checkedAtValue(right) ||
        puuidOf(left).localeCompare(puuidOf(right)),
    );
  const ordinarySlots = Math.max(0, input.ordinaryLimit - required.length);
  return [...required, ...ordinary.slice(0, ordinarySlots)];
}
