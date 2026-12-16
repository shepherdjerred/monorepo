import { describe, expect, test } from "vitest";
import { z } from "zod";
import { useSynthesizedApp } from "#src/testing.ts";

const ConfigurationSchema = z.looseObject({
  data: z.record(z.string(), z.record(z.string(), z.unknown())),
  variable: z.record(z.string(), z.unknown()),
  resource: z.record(z.string(), z.record(z.string(), z.unknown())),
  terraform: z.looseObject({
    required_providers: z.record(
      z.string(),
      z.object({ source: z.string(), version: z.string() }),
    ),
    encryption: z.unknown(),
  }),
});

const readStack = useSynthesizedApp();
const federation = () => readStack("anthropic-federation", ConfigurationSchema);

const WORKLOADS = "${var.anthropic_federation_workloads}";

describe("anthropic-federation", () => {
  test("keeps the addresses of its state", () => {
    const { resource, data, variable } = federation();
    expect(
      Object.entries(resource).flatMap(([type, byName]) =>
        Object.keys(byName).map((name) => `${type}.${name}`),
      ),
    ).toEqual([
      "anthropic_federation_issuer.cluster",
      "anthropic_federation_rule.workload",
      "anthropic_service_account.workload",
      "anthropic_service_account_workspace.workload",
      "anthropic_spend_limit.workspace_managed",
      "anthropic_workspace.managed",
      "onepassword_item.workload_identity",
    ]);
    expect(Object.keys(data)).toEqual(["anthropic_organization"]);
    expect(Object.keys(data["anthropic_organization"] ?? {})).toEqual([
      "current",
    ]);
    expect(Object.keys(variable).toSorted()).toEqual([
      "anthropic_federation_issuer",
      "anthropic_federation_manage_workspace_spend_limits",
      "anthropic_federation_workloads",
      "anthropic_federation_workspaces",
      "tofu_state_encryption_passphrase",
    ]);
  });

  test("keys every workload resource by the same workload map", () => {
    const { resource } = federation();
    for (const address of [
      ["anthropic_service_account", "workload"],
      ["anthropic_service_account_workspace", "workload"],
      ["anthropic_federation_rule", "workload"],
      ["onepassword_item", "workload_identity"],
    ] as const) {
      expect(
        resource[address[0]]?.[address[1]],
        address.join("."),
      ).toMatchObject({ for_each: WORKLOADS });
    }
    expect(resource["anthropic_federation_rule"]?.["workload"]).toMatchObject({
      depends_on: ["anthropic_service_account_workspace.workload"],
      match: {
        audience: "https://api.anthropic.com",
        subject_prefix:
          "system:serviceaccount:${each.value.namespace}:${each.value.kubernetes_service_account}",
      },
      oauth_scope: "workspace:inference",
      workspace_id:
        "${anthropic_workspace.managed[each.value.workspace_key].id}",
    });
  });

  test("protects the cluster federation issuer from accidental destruction", () => {
    const { resource } = federation();
    expect(resource["anthropic_federation_issuer"]?.["cluster"]).toMatchObject({
      check_jti: true,
      lifecycle: { prevent_destroy: true },
    });
  });

  test("scopes each monthly cap to its existing inference workspace", () => {
    const { resource } = federation();
    expect(
      resource["anthropic_spend_limit"]?.["workspace_managed"],
    ).toMatchObject({
      for_each:
        "${var.anthropic_federation_manage_workspace_spend_limits ? var.anthropic_federation_workspaces : {}}",
      amount: "${each.value.monthly_spend_limit_cents}",
      period: "monthly",
      lifecycle: { prevent_destroy: true },
      scope: {
        type: "workspace",
        workspace_id: "${anthropic_workspace.managed[each.key].id}",
      },
    });
  });

  test("hands the identifiers off as non-secret STRING fields", () => {
    const { resource } = federation();
    expect(resource["onepassword_item"]?.["workload_identity"]).toMatchObject({
      vault: "v64ocnykdqju4ui6j6pua56xw4",
      category: "secure_note",
      section: [
        {
          label: "federation",
          field: [
            { label: "ANTHROPIC_ORGANIZATION_ID", type: "STRING" },
            { label: "ANTHROPIC_FEDERATION_RULE_ID", type: "STRING" },
            { label: "ANTHROPIC_SERVICE_ACCOUNT_ID", type: "STRING" },
            { label: "ANTHROPIC_WORKSPACE_ID", type: "STRING" },
          ],
        },
      ],
    });
  });

  test("keeps the provider constraints its lock file records, and encrypts state", () => {
    const { terraform } = federation();
    expect(terraform.required_providers).toEqual({
      anthropic: {
        source: "registry.terraform.io/ippontech/anthropic",
        version: "1.96.0",
      },
      onepassword: { source: "1password/onepassword", version: "~> 3.0" },
    });
    expect(terraform.encryption).toMatchObject({
      state: { method: "method.aes_gcm.encrypted", enforced: true },
      plan: { method: "method.aes_gcm.encrypted", enforced: true },
    });
  });
});
