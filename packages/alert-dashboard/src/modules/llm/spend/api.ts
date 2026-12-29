import { useMutation, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";

import { llmQueryKeys, mutateLlmJson } from "#modules/llm/api.ts";
import type {
  CreateGrantRequestSchema,
  UpdatePlanRequestSchema,
} from "#modules/llm/reports/query-schema.ts";
import { GrantSchema, PlanSchema } from "#modules/llm/reports/schema.ts";

/**
 * Credits change every money figure, so each write refreshes all reports. A
 * failed one does too, because it may have been made without an answer.
 */
function useReportMutation<TInput, TResult>(
  mutationFn: (input: TInput) => Promise<TResult>,
) {
  const queryClient = useQueryClient();
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: [...llmQueryKeys.all, "report"],
    });
  return useMutation({
    mutationFn,
    onSuccess: refresh,
    onError: () => {
      // The reason shows at once; the reports may take a while.
      void refresh();
    },
  });
}

export function useUpdatePlan(provider: string) {
  return useReportMutation((input: z.infer<typeof UpdatePlanRequestSchema>) =>
    mutateLlmJson(
      `/finance/plans/${encodeURIComponent(provider)}`,
      "PATCH",
      PlanSchema,
      input,
    ),
  );
}

export function useCreateGrant() {
  return useReportMutation((input: z.infer<typeof CreateGrantRequestSchema>) =>
    mutateLlmJson("/finance/grants", "POST", GrantSchema, input),
  );
}

export function useDeleteGrant() {
  return useReportMutation((id: string) =>
    mutateLlmJson(
      `/finance/grants/${encodeURIComponent(id)}`,
      "DELETE",
      z.object({ deleted: z.string() }),
    ),
  );
}
