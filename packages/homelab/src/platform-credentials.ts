import { z } from "zod";
import { dnsLabel, onePasswordItemTitle } from "./platform-model-fields.ts";
import anthropicFederationDesiredState from "./tofu/anthropic-federation/desired-state.json" with { type: "json" };
import googleDesiredState from "./tofu/google/desired-state.json" with { type: "json" };

/**
 * A credential an OpenTofu stack mints and writes to a 1Password item, which
 * workloads read by item title. `namespace` is set when the credential is
 * issued for one namespace. `consumer: "external"` marks a credential read
 * outside Kubernetes (for example, by the local `toolkit` CLI), so it is not
 * expected to have a cluster `OnePasswordItem`.
 */
export const ScopedCredentialSchema = z.strictObject({
  itemTitle: onePasswordItemTitle,
  writer: z.strictObject({
    stack: dnsLabel,
    /** `<type>.<name>`, without any `for_each` key. */
    resource: z.string().regex(/^[a-z0-9_]+\.[a-z0-9_]+$/),
  }),
  namespace: dnsLabel.optional(),
  consumer: z.enum(["kubernetes", "external"]).optional(),
});
export type ScopedCredential = z.infer<typeof ScopedCredentialSchema>;

export const GoogleBillingExportSchema = z.strictObject({
  reader: ScopedCredentialSchema.omit({ consumer: true }).extend({
    namespace: z.literal("temporal"),
  }),
  field: z.literal("GOOGLE_LLM_BILLING_SERVICE_ACCOUNT_JSON"),
  connection: z
    .strictObject({
      table: z.string().regex(/^[a-z][a-z0-9-]{4,29}\.\w+\.\w+$/u),
      geminiProject: z.string().regex(/^[a-z][a-z0-9-]{4,29}$/u),
    })
    .nullable(),
});

const WorkloadCredentialsSchema = z.record(
  z.string(),
  z.looseObject({
    onepassword_item_title: onePasswordItemTitle,
    namespace: dnsLabel.optional(),
  }),
);
const GoogleWebInsightsSchema = z.looseObject({
  onepassword_item_title: onePasswordItemTitle,
});
const GoogleDesiredStateSchema = z.looseObject({
  google_workloads: WorkloadCredentialsSchema,
  google_web_insights: GoogleWebInsightsSchema.nullable().optional(),
});
const AnthropicFederationDesiredStateSchema = z.looseObject({
  anthropic_federation_workloads: WorkloadCredentialsSchema,
});

export function resolveScopedCredentials(model: {
  scopedCredentials: readonly ScopedCredential[];
  googleBillingExport?: z.infer<typeof GoogleBillingExportSchema> | undefined;
}): ScopedCredential[] {
  const fromDesiredState = (
    workloads: z.infer<typeof WorkloadCredentialsSchema>,
    writer: ScopedCredential["writer"],
  ): ScopedCredential[] =>
    Object.values(workloads).map((workload) => ({
      itemTitle: workload.onepassword_item_title,
      writer,
      ...(workload.namespace === undefined
        ? {}
        : { namespace: workload.namespace }),
    }));
  const parsedGoogle = GoogleDesiredStateSchema.parse(googleDesiredState);
  const webInsightsCredentials: ScopedCredential[] =
    parsedGoogle.google_web_insights == null
      ? []
      : [
          {
            itemTitle: parsedGoogle.google_web_insights.onepassword_item_title,
            writer: {
              stack: "google",
              resource: "onepassword_item.web_insights",
            },
            namespace: "temporal",
          },
        ];
  return [
    ...model.scopedCredentials,
    ...(model.googleBillingExport === undefined
      ? []
      : [model.googleBillingExport.reader]),
    ...fromDesiredState(parsedGoogle.google_workloads, {
      stack: "google",
      resource: "onepassword_item.gemini",
    }),
    ...webInsightsCredentials,
    ...fromDesiredState(
      AnthropicFederationDesiredStateSchema.parse(
        anthropicFederationDesiredState,
      ).anthropic_federation_workloads,
      {
        stack: "anthropic-federation",
        resource: "onepassword_item.workload_identity",
      },
    ),
  ];
}
