import type { UncountedAccount } from "@shepherdjerred/finance/server/ledger/accounts-view.ts";
import type {
  SourceHealth,
  SourceStatus,
} from "@shepherdjerred/finance/server/types.ts";

export const STATUS_LABELS: Readonly<Record<SourceStatus, string>> = {
  connected: "Connected",
  stale: "Late",
  needs_login: "Signed out",
  failing: "Not working",
  not_configured: "Not set up",
};

export function needsAttention(source: SourceHealth): boolean {
  return source.status !== "connected" && source.status !== "not_configured";
}

/** Everything only a person can put right: the header counts what Accounts lists. */
export function attentionOf(
  sources: readonly SourceHealth[],
  uncounted: readonly UncountedAccount[],
) {
  const broken = sources.filter((source) => needsAttention(source));
  const added = uncounted.filter((account) => account.isNew);
  return { broken, added, count: broken.length + added.length };
}
