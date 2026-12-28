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
  OpenAiComplimentarySchema,
  type BalanceSnapshotInput,
} from "#modules/llm/schema.ts";

export const llmFinanceKeys = {
  balanceSnapshots: () => [...llmQueryKeys.all, "balance-snapshots"] as const,
  openAiComplimentary: () =>
    [...llmQueryKeys.all, "openai-complimentary"] as const,
};
const REFRESH_MS = 30_000;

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
