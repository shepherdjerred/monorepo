import { z } from "zod";
import {
  nonEmptyString,
  onePasswordItemTitle,
  optionalNonEmptyString,
  resourceMap,
  schemaReference,
} from "./platform-desired-state-fields.ts";

const anthropicCentAmount = z
  .string()
  .regex(
    /^\d+$/u,
    "Anthropic spend limit amount must be a non-negative integer cent string",
  );

export const anthropicDesiredState = z
  .strictObject({
    $schema: schemaReference,
    platform: z.literal("anthropic"),
    anthropic_manage_spend_limits: z.boolean().optional(),
    anthropic_workspaces: resourceMap(
      z.strictObject({
        name: nonEmptyString,
        workspace_id: optionalNonEmptyString,
      }),
    ),
    anthropic_api_keys: resourceMap(
      z.discriminatedUnion("status", [
        z.strictObject({
          api_key_id: nonEmptyString,
          name: nonEmptyString,
          status: z.enum(["active", "inactive"]),
          vault_item_id: nonEmptyString,
          vault_field: nonEmptyString,
          vault_json_path: optionalNonEmptyString,
        }),
        z.strictObject({
          api_key_id: nonEmptyString,
          name: nonEmptyString,
          status: z.literal("archived"),
        }),
      ]),
    ),
    anthropic_workspace_members: resourceMap(
      z.strictObject({
        workspace_key: nonEmptyString,
        user_id: nonEmptyString,
        workspace_role: nonEmptyString,
      }),
    ),
    anthropic_organization_spend_limits: resourceMap(
      z.strictObject({
        amount: anthropicCentAmount,
        period: z.literal("monthly").default("monthly"),
      }),
    ).default({}),
    anthropic_workspace_spend_limits: resourceMap(
      z.strictObject({
        workspace_key: nonEmptyString,
        amount: anthropicCentAmount,
        period: z.literal("monthly").default("monthly"),
      }),
    ).default({}),
  })
  .superRefine((state, ctx) => {
    for (const [key, limit] of Object.entries(
      state.anthropic_workspace_spend_limits,
    )) {
      if (!Object.hasOwn(state.anthropic_workspaces, limit.workspace_key)) {
        ctx.addIssue({
          code: "custom",
          path: ["anthropic_workspace_spend_limits", key, "workspace_key"],
          message: `Unknown Anthropic workspace key "${limit.workspace_key}"`,
        });
      }
    }
  });

const kubernetesIdentityName = z
  .string()
  .max(63)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u);

export const anthropicFederationDesiredState = z.strictObject({
  $schema: schemaReference,
  platform: z.literal("anthropic-federation"),
  anthropic_federation_manage_workspace_spend_limits: z.boolean(),
  anthropic_federation_workspaces: resourceMap(
    z.strictObject({
      name: nonEmptyString,
      monthly_spend_limit_cents: anthropicCentAmount,
    }),
  ),
  anthropic_federation_issuer: z.strictObject({
    name: z.string().regex(/^[a-z0-9-]+$/u),
    issuer_url: z.string().startsWith("https://"),
    jwks_keys_json: nonEmptyString,
    max_jwt_lifetime_seconds: z.number().int().min(60).max(176_400),
  }),
  anthropic_federation_workloads: resourceMap(
    z.strictObject({
      workspace_key: nonEmptyString,
      namespace: kubernetesIdentityName,
      kubernetes_service_account: kubernetesIdentityName.refine(
        (name) => name !== "default",
        "Use a dedicated service account for Anthropic federation",
      ),
      // Anthropic caps a minted token at twice the remaining assertion
      // lifetime. Projected tokens live for 600 seconds.
      token_lifetime_seconds: z.number().int().min(60).max(1200),
      onepassword_item_title: onePasswordItemTitle,
    }),
  ),
});
