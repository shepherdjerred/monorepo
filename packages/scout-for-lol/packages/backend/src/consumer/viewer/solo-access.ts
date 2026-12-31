import type { AccountUser } from "#src/lib/account-user.ts";
import { flagUserOf } from "#src/configuration/flag-user.ts";
import { isPolicyEnabled } from "#src/configuration/flags.ts";

/**
 * Whether a person may use Scout without sharing a server with it.
 *
 * About one person, never a server: this says nothing about whether they do
 * share one. `viewer-scope.ts` decides that.
 */
export async function soloAccessEnabled(user: AccountUser): Promise<boolean> {
  return await isPolicyEnabled("scout_solo_access_enabled", {
    user: flagUserOf(user),
  });
}
