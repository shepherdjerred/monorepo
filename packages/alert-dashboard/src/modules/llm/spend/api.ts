import { z } from "zod";

import {
  llmQueryKeys,
  mutateLlmJson,
  useLlmMutation,
} from "#modules/llm/api.ts";
import type {
  CreateGrantRequestSchema,
  UpdatePlanRequestSchema,
} from "#modules/llm/reports/query-schema.ts";
import { GrantSchema, PlanSchema } from "#modules/llm/reports/schema.ts";

/** Credits change every money figure, so each write refreshes all reports. */
const REPORTS = [...llmQueryKeys.all, "report"] as const;

export function useUpdatePlan(provider: string) {
  return useLlmMutation(
    (input: z.infer<typeof UpdatePlanRequestSchema>) =>
      mutateLlmJson(
        `/finance/plans/${encodeURIComponent(provider)}`,
        "PATCH",
        PlanSchema,
        input,
      ),
    REPORTS,
  );
}

export function useCreateGrant() {
  return useLlmMutation(
    (input: z.infer<typeof CreateGrantRequestSchema>) =>
      mutateLlmJson("/finance/grants", "POST", GrantSchema, input),
    REPORTS,
  );
}

export function useDeleteGrant() {
  return useLlmMutation(
    (id: string) =>
      mutateLlmJson(
        `/finance/grants/${encodeURIComponent(id)}`,
        "DELETE",
        z.object({ deleted: z.string() }),
      ),
    REPORTS,
  );
}
