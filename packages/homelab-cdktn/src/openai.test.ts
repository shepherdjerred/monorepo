import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  VersionedTerraformSchema,
  importedStackSchema,
  useSynthesizedApp,
} from "#src/testing.ts";

const ConfigurationSchema = importedStackSchema(VersionedTerraformSchema, {
  provider: z.record(z.string(), z.unknown()),
});

const readStack = useSynthesizedApp();
const openai = () => readStack("openai", ConfigurationSchema);

describe("openai", () => {
  test("keeps the addresses and instance keys of its state", () => {
    const { resource, variable, output } = openai();
    // Every resource iterates the variable of its HCL `for_each`, so instance
    // keys stay the desired-state keys.
    expect(
      Object.entries(resource).flatMap(([type, byName]) =>
        Object.entries(byName).map(([name, body]) => [
          `${type}.${name}`,
          body["for_each"],
        ]),
      ),
    ).toEqual([
      ["openai_certificate.managed", "${var.openai_certificates}"],
      ["openai_group.managed", "${var.openai_groups}"],
      ["openai_group_role.managed", "${var.openai_group_roles}"],
      ["openai_group_user.managed", "${var.openai_group_users}"],
      [
        "openai_organization_spend_alert.managed",
        "${var.openai_organization_spend_alerts}",
      ],
      [
        "openai_organization_spend_limit.managed",
        "${var.openai_organization_spend_limits}",
      ],
      ["openai_organization_user.managed", "${var.openai_organization_users}"],
      ["openai_project.managed", "${var.openai_projects}"],
      [
        "openai_project_api_key_spend_limit.managed",
        "${var.openai_project_api_key_spend_limits}",
      ],
      [
        "openai_project_data_retention.managed",
        "${var.openai_project_data_retention}",
      ],
      ["openai_project_group.managed", "${var.openai_project_groups}"],
      [
        "openai_project_group_role.managed",
        "${var.openai_project_group_roles}",
      ],
      [
        "openai_project_hosted_tool_permissions.managed",
        "${var.openai_project_hosted_tool_permissions}",
      ],
      [
        "openai_project_model_permissions.managed",
        "${var.openai_project_model_permissions}",
      ],
      [
        "openai_project_rate_limit.managed",
        "${var.openai_project_rate_limits}",
      ],
      [
        "openai_project_service_account.service_accounts",
        "${var.openai_service_accounts}",
      ],
      [
        "openai_project_spend_alert.managed",
        "${var.openai_project_spend_alerts}",
      ],
      [
        "openai_project_spend_limit.managed",
        "${var.openai_project_spend_limits}",
      ],
      ["openai_project_user_role.managed", "${var.openai_project_users}"],
      ["openai_role.managed", "${var.openai_roles}"],
      ["openai_user_role.managed", "${var.openai_user_roles}"],
    ]);
    expect(Object.keys(variable)).toHaveLength(23);
    expect(variable["openai_project_api_key_spend_limits"]).toMatchObject({
      default: {},
    });
    expect(variable["openai_certificate_values"]).toMatchObject({
      sensitive: true,
      type: "map(string)",
    });
    expect(Object.keys(output).toSorted()).toEqual([
      "openai_project_ids",
      "openai_service_account_handoffs",
    ]);
    expect(output["openai_service_account_handoffs"]).toMatchObject({
      sensitive: true,
      value: expect.stringContaining("service_account_id = account.id"),
      depends_on: [
        "openai_project_hosted_tool_permissions.managed",
        "openai_project_model_permissions.managed",
        "openai_project_api_key_spend_limit.managed",
      ],
    });
  });

  test("protects imported users and groups, and orders spend alerts after hard limits", () => {
    const { resource } = openai();
    expect(resource["openai_organization_user"]?.["managed"]).toMatchObject({
      lifecycle: { prevent_destroy: true },
    });
    expect(resource["openai_group"]?.["managed"]).toMatchObject({
      lifecycle: { prevent_destroy: true },
    });
    // A raised alert above the live hard limit is a 400, so limits go first.
    expect(
      resource["openai_project_spend_limit"]?.["managed"]?.["depends_on"],
    ).toBeUndefined();
    expect(
      resource["openai_project_spend_alert"]?.["managed"]?.["depends_on"],
    ).toEqual([
      "openai_project_spend_limit.managed",
      "openai_project_api_key_spend_limit.managed",
    ]);
  });

  test("key caps follow the matching project cap", () => {
    const { resource } = openai();
    const linked =
      "var.openai_project_spend_limits[each.value.project_spend_limit_key]";
    expect(
      resource["openai_project_api_key_spend_limit"]?.["managed"],
    ).toMatchObject({
      api_key_id:
        "${each.value.service_account_key != null ? openai_project_service_account.service_accounts[each.value.service_account_key].api_key_id : each.value.api_key_id}",
      depends_on: ["openai_project_spend_limit.managed"],
      project_id: `\${openai_project.managed[${linked}.project_key].id}`,
      threshold_amount: `\${${linked}.threshold_amount}`,
      currency: `\${${linked}.currency}`,
      interval: `\${${linked}.interval}`,
    });
  });

  test("declares both providers under their local names and selects the companion only for service accounts", () => {
    const { terraform, provider, resource } = openai();
    expect(terraform.required_version).toBe(">= 1.9.0");
    expect(terraform.required_providers).toEqual({
      openai: { source: "openai/openai", version: "~> 1.1" },
      openaikeys: { source: "jianyuan/openai", version: "~> 0.7" },
    });
    expect(provider).toEqual({ openai: [{}], openaikeys: [{}] });
    expect(
      Object.entries(resource).flatMap(([type, byName]) =>
        Object.values(byName).flatMap((body) =>
          "provider" in body ? [[type, body["provider"]]] : [],
        ),
      ),
    ).toEqual([["openai_project_service_account", "openaikeys"]]);
  });

  test("imports only the Misc spend limit and the declared projects, groups, certificates and users", () => {
    const { import: imports } = openai();
    expect(imports).toEqual([
      {
        for_each:
          '${{ for key, value in var.openai_project_spend_limits : key => value if contains(["misc-monthly"], key) }}',
        to: "openai_project_spend_limit.managed[each.key]",
        id: "${var.openai_projects[each.value.project_key].project_id}",
      },
      {
        for_each:
          "${{ for name, project in var.openai_projects : name => project if try(project.project_id, null) != null }}",
        to: "openai_project.managed[each.key]",
        id: "${each.value.project_id}",
      },
      {
        for_each: "${var.openai_groups}",
        to: "openai_group.managed[each.key]",
        id: "${each.value.group_id}",
      },
      {
        for_each: "${var.openai_certificates}",
        to: "openai_certificate.managed[each.key]",
        id: "${each.value.certificate_id}",
      },
      {
        for_each: "${var.openai_organization_users}",
        to: "openai_organization_user.managed[each.key]",
        id: "${each.value.user_id}",
      },
    ]);
  });

  test("keeps no moved or removed blocks after migration", () => {
    const { moved, removed } = openai();
    expect(moved).toBeUndefined();
    expect(removed).toBeUndefined();
  });

  test("encrypts state and plans with the key provider its state records", () => {
    const { terraform } = openai();
    expect(terraform.encryption).toMatchObject({
      key_provider: { pbkdf2: { state: {} } },
      state: { method: "method.aes_gcm.encrypted", enforced: true },
      plan: { method: "method.aes_gcm.encrypted", enforced: true },
    });
  });
});
