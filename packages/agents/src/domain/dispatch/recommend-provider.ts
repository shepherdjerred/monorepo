import type {
  ProviderQuotaSnapshot,
  RecommendProviderInput,
  RecommendProviderResponse,
} from "@shepherdjerred/agent-identity/dispatch-contract";
import { rankProviders } from "#domain/dispatch/provider-ranking.ts";

/**
 * Pick a provider for a session launched outside the dispatch queue, such as
 * an incident commander. Unlike queued dispatch, it never guesses: a provider
 * without a usage reading is left out, and unreadable usage is reported so the
 * caller can apply and record its own default.
 */
export function recommendProvider(
  measured: readonly ProviderQuotaSnapshot[] | null,
  input: RecommendProviderInput,
  now: Date,
): RecommendProviderResponse {
  const candidates = (measured ?? []).filter((quota) =>
    input.candidates.includes(quota.provider),
  );
  if (candidates.length === 0) {
    return { provider: null, reason: "usage_unavailable", remainingPct: null };
  }
  const top = rankProviders(candidates, {}, "auto", now).ranked[0];
  return top === undefined
    ? { provider: null, reason: "all_providers_exhausted", remainingPct: null }
    : {
        provider: top.provider,
        reason: "highest_ranked_provider",
        remainingPct: top.remainingPct,
      };
}
