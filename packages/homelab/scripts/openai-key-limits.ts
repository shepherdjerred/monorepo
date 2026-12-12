import type { z } from "zod";

type OpenAiSpendState = {
  openai_project_spend_limits: Record<string, unknown>;
  openai_project_api_key_spend_limits: Record<
    string,
    { project_spend_limit_key: string; api_key_id: string }
  >;
};

export function validateOpenAiKeyLimits(
  state: OpenAiSpendState,
  ctx: z.RefinementCtx,
): void {
  const seen = new Set<string>();
  for (const [name, limit] of Object.entries(
    state.openai_project_api_key_spend_limits,
  )) {
    if (
      !Object.hasOwn(
        state.openai_project_spend_limits,
        limit.project_spend_limit_key,
      )
    ) {
      ctx.addIssue({
        code: "custom",
        path: [
          "openai_project_api_key_spend_limits",
          name,
          "project_spend_limit_key",
        ],
        message: "Must reference a declared project spend limit",
      });
    }
    if (seen.has(limit.api_key_id)) {
      ctx.addIssue({
        code: "custom",
        path: ["openai_project_api_key_spend_limits", name, "api_key_id"],
        message: "An API key may have only one spend limit",
      });
    }
    seen.add(limit.api_key_id);
  }
}
