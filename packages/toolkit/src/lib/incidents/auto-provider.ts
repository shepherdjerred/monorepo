import {
  createAgentDispatchClient,
  DISPATCH_PROVIDERS,
  type AgentDispatchClient,
} from "#lib/agent/dispatch/client.ts";

/** Used when usage cannot decide, so an incident still gets a commander. */
export const AUTO_PROVIDER_FALLBACK = "antigravity";

export type AutoProviderChoice = {
  readonly provider: string;
  /** Why this provider, for the incident timeline. */
  readonly note: string;
};

type RecommendClient = Pick<AgentDispatchClient, "recommendProvider">;

/**
 * Pick the provider for `"auto"` incident dispatch from remaining usage. Never
 * throws: an incident must not wait on the usage service.
 */
export async function resolveAutoProvider(
  client: () => Promise<RecommendClient> = createAgentDispatchClient,
): Promise<AutoProviderChoice> {
  let reason: string;
  try {
    const agents = await client();
    const choice = await agents.recommendProvider({
      candidates: [...DISPATCH_PROVIDERS],
    });
    if (choice.provider !== null) {
      const left =
        choice.remainingPct === null
          ? ""
          : ` with ${String(Math.round(choice.remainingPct))}% left`;
      return {
        provider: choice.provider,
        note: `chosen by remaining usage${left}`,
      };
    }
    reason =
      choice.reason === "all_providers_exhausted"
        ? "every provider is out of quota"
        : "usage could not be read";
  } catch (error) {
    reason = `usage could not be read: ${error instanceof Error ? error.message : String(error)}`;
  }
  return {
    provider: AUTO_PROVIDER_FALLBACK,
    note: `default provider, because ${reason}`,
  };
}
