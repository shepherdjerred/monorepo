import { z } from "zod";

const nonEmptyString = z.string().min(1);

export const openAiKeyScopes = z
  .array(z.string().regex(/^api\.[a-z_.]+\.(?:read|write|request)$/u))
  .min(1)
  .refine((scopes) => new Set(scopes).size === scopes.length, {
    message: "OpenAI key scopes must be unique",
  });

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

export const openAiApiKeySpendLimit = z.union([
  z.strictObject({
    project_spend_limit_key: nonEmptyString,
    api_key_id: nonEmptyString,
  }),
  z.strictObject({
    project_spend_limit_key: nonEmptyString,
    service_account_key: nonEmptyString,
  }),
]);

type OpenAiSpendState = {
  openai_project_spend_limits: Record<string, { project_key: string }>;
  openai_service_accounts: Record<string, { project_key: string }>;
  openai_project_api_key_spend_limits: Record<
    string,
    z.infer<typeof openAiApiKeySpendLimit>
  >;
};

function declaredProject(
  entries: Readonly<Record<string, { project_key: string }>>,
  key: string,
): string | undefined {
  return Object.hasOwn(entries, key) ? entries[key]?.project_key : undefined;
}

export function validateOpenAiKeyLimits(
  state: OpenAiSpendState,
  ctx: z.RefinementCtx,
): void {
  const seen = new Set<string>();
  for (const [name, limit] of Object.entries(
    state.openai_project_api_key_spend_limits,
  )) {
    const project = declaredProject(
      state.openai_project_spend_limits,
      limit.project_spend_limit_key,
    );
    const { field, reference } =
      "api_key_id" in limit
        ? { field: "api_key_id", reference: limit.api_key_id }
        : {
            field: "service_account_key",
            reference: limit.service_account_key,
          };
    if (project === undefined) {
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
    if (field === "service_account_key") {
      const accountProject = declaredProject(
        state.openai_service_accounts,
        reference,
      );
      if (
        accountProject === undefined ||
        (project !== undefined && accountProject !== project)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["openai_project_api_key_spend_limits", name, field],
          message:
            "Must reference a declared service account in the project that owns this spend limit",
        });
      }
    }
    const identity = `${field}:${reference}`;
    if (seen.has(identity)) {
      ctx.addIssue({
        code: "custom",
        path: ["openai_project_api_key_spend_limits", name, field],
        message: "An API key may have only one spend limit",
      });
    }
    seen.add(identity);
  }
}
