import {
  queryOptions,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { z } from "zod";

import {
  fetchLlmJson,
  fetchLlmOutcome,
  mutateLlmJson,
  llmQueryKeys,
} from "#modules/llm/api.ts";
import {
  BalanceSnapshotSchema,
  type BalanceSnapshotInput,
} from "./snapshot-details.ts";
import { OpenAiComplimentarySchema } from "#modules/llm/schema.ts";

export const llmFinanceKeys = {
  balanceSnapshots: () => [...llmQueryKeys.all, "balance-snapshots"] as const,
  openAiComplimentary: () =>
    [...llmQueryKeys.all, "openai-complimentary"] as const,
};
const REFRESH_MS = 30_000;

const money = z.number().nullable();
const instant = z.iso.datetime({ offset: true });
export const RunwaySchema = z.object({
  provider: z.string(),
  observed_at: instant.nullable(),
  expires_at: instant.nullable(),
  grant_usd: money,
  included_usd: money,
  purchased_usd: money,
  estimated_remaining_usd: money,
  daily_allowance_usd: money,
  daily_spend_usd: money,
  depletion_at: instant.nullable(),
  projected_purchased_usd: money,
  purchased_used_usd: money,
  stale: z.boolean(),
  needs_observation: z.boolean(),
  at_risk: z.boolean(),
  complimentary: z
    .object({
      flagship_tokens: z.number(),
      mini_tokens: z.number(),
      unclassified_tokens: z.number(),
      flagship_limit: z.number(),
      mini_limit: z.number(),
      reported_at: instant,
      savings_usd: money,
    })
    .nullable(),
});
export type Runway = z.infer<typeof RunwaySchema>;

export function runwayQuery() {
  return queryOptions({
    queryKey: [...llmQueryKeys.all, "report", "runway"] as const,
    queryFn: ({ signal }) =>
      fetchLlmOutcome("/finance/runway", RunwaySchema.array(), signal),
    retry: false,
    refetchInterval: REFRESH_MS,
  });
}

export function llmBalanceSnapshotsQuery() {
  return queryOptions({
    queryKey: llmFinanceKeys.balanceSnapshots(),
    queryFn: ({ signal }) =>
      fetchLlmOutcome(
        "/finance/balance-snapshots",
        z.array(BalanceSnapshotSchema),
        signal,
      ),
    retry: false,
  });
}

export function useRecordBalanceSnapshot() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: BalanceSnapshotInput) =>
      mutateLlmJson(
        "/finance/balance-snapshots",
        "POST",
        BalanceSnapshotSchema,
        input,
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: [...llmQueryKeys.all, "report"],
      });
      await queryClient.invalidateQueries({
        queryKey: llmFinanceKeys.balanceSnapshots(),
      });
    },
  });
}

export function llmOpenAiComplimentaryQuery() {
  return queryOptions({
    queryKey: llmFinanceKeys.openAiComplimentary(),
    queryFn: ({ signal }) =>
      fetchLlmJson(
        "/finance/openai-complimentary",
        OpenAiComplimentarySchema,
        signal,
      ),
    retry: false,
    refetchInterval: REFRESH_MS,
  });
}
