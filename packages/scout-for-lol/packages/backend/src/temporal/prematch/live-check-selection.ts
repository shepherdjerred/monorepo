import type { PollableRiotAccount } from "#src/database/tenancy/scope.ts";
import { shouldCheckPlayer } from "#src/utils/polling-intervals.ts";

function liveCheckedAtValue(account: PollableRiotAccount): number {
  return account.lastLiveCheckedAt?.getTime() ?? Number.NEGATIVE_INFINITY;
}

/**
 * The accounts one live-game scan looks at: those due by their own live-check
 * time, longest unchecked first, up to `limit`.
 *
 * The finished-games pass must not appear here. It runs on the same minute as
 * every second scan, so when both shared one time a pass that kept up marked
 * accounts as checked before the scan reached them. The accounts late in the
 * order then lost every time, and their live games were found late or never.
 */
export function selectLiveCheckAccounts(input: {
  accounts: readonly PollableRiotAccount[];
  currentTime: Date;
  limit: number;
}): { due: number; selected: PollableRiotAccount[] } {
  const due = input.accounts
    .filter((account) =>
      shouldCheckPlayer(
        account.lastMatchTime,
        account.lastLiveCheckedAt,
        input.currentTime,
      ),
    )
    .toSorted(
      (left, right) =>
        liveCheckedAtValue(left) - liveCheckedAtValue(right) ||
        left.puuid.localeCompare(right.puuid),
    );
  return { due: due.length, selected: due.slice(0, input.limit) };
}
