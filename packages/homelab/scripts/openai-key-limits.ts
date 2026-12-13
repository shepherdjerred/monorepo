import { z } from "zod";

const nonEmptyString = z.string().min(1);

export const openAiSpendAlert = z.strictObject({
  threshold_amount: z.number(),
  currency: nonEmptyString,
  interval: nonEmptyString,
  notification_channel_type: nonEmptyString,
  notification_channel_recipients: z.array(nonEmptyString),
  notification_channel_subject_prefix: nonEmptyString.optional(),
});

export const openAiSpendLimit = z.strictObject({
  threshold_amount: z.number(),
  currency: nonEmptyString,
  interval: nonEmptyString,
});

// Project-scoped alerts and limits must name the project they bind to.
export const openAiProjectSpendAlert = openAiSpendAlert.extend({
  project_key: nonEmptyString,
});

export const openAiProjectSpendLimit = openAiSpendLimit.extend({
  project_key: nonEmptyString,
});

export const openAiApiKeySpendLimit = z.strictObject({
  project_spend_limit_key: nonEmptyString,
  api_key_id: nonEmptyString,
});

type OpenAiSpendState = {
  openai_project_spend_limits: Record<string, unknown>;
  openai_project_api_key_spend_limits: Record<
    string,
    z.infer<typeof openAiApiKeySpendLimit>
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
