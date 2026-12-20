import { describe, expect, test } from "vitest";
import { z } from "zod";
import { localProviderPin } from "homelab/scripts/tofu/local-providers.ts";
import { APPLE_APPS } from "homelab/src/apple-apps.ts";
import { pinnedProviderVersion } from "#src/homelab-stack.ts";
import {
  ProviderBlocksSchema,
  VariablesSchema,
  VersionedTerraformSchema,
  useSynthesizedApp,
} from "#src/testing.ts";

const AppleConfigSchema = z.looseObject({
  terraform: VersionedTerraformSchema,
  provider: ProviderBlocksSchema,
  variable: VariablesSchema,
  resource: z.record(z.string(), z.record(z.string(), z.looseObject({}))),
  data: z
    .record(z.string(), z.record(z.string(), z.looseObject({})))
    .optional(),
  check: z.record(z.string(), z.looseObject({})).optional(),
  import: z
    .array(z.strictObject({ to: z.string(), id: z.string() }))
    .optional(),
});

const readStack = useSynthesizedApp();

async function assertEncryptedAppleProvider(
  stack: "apple" | "apple-portal",
  expectedProvider: Record<string, unknown>,
) {
  const config = readStack(stack, AppleConfigSchema);
  const pin = await localProviderPin("shepherdjerred/apple");
  expect(config.terraform.required_providers["apple"]).toEqual({
    source: "shepherdjerred/apple",
    version: pin.version,
  });
  expect(config.terraform.required_providers["onepassword"]).toEqual({
    source: "1password/onepassword",
    version: pinnedProviderVersion(
      "registry.opentofu.org/1password/onepassword",
    ),
  });
  expect(config.terraform.encryption).toBeDefined();
  expect(config.provider["apple"]).toEqual([expectedProvider]);
  expect(config.provider["onepassword"]).toEqual([{}]);
  return config;
}

describe("apple OpenTofu stacks", () => {
  test("apple stack uses api_key mode, enforces AES-GCM state encryption, adopts live team resources, and defines signing checks", async () => {
    const config = await assertEncryptedAppleProvider("apple", {
      auth_mode: "api_key",
      team_id: APPLE_APPS.teamId,
      issuer_id: "${var.asc_issuer_id}",
      key_id: "${var.asc_key_id}",
      private_key: "${var.asc_private_key}",
    });

    const bundleIds = config.resource["apple_bundle_id"] ?? {};
    expect(Object.keys(bundleIds)).toHaveLength(10);
    expect(Object.keys(bundleIds).toSorted()).toEqual(
      APPLE_APPS.bundleIds.map((b) => b.key).toSorted(),
    );
    for (const [key, body] of Object.entries(bundleIds)) {
      expect(body["lifecycle"], `apple_bundle_id.${key}`).toEqual({
        prevent_destroy: true,
      });
    }

    const devices = config.resource["apple_device"] ?? {};
    expect(Object.keys(devices).toSorted()).toEqual([
      "jerred_ipad_pro",
      "jerred_iphone",
      "jerred_macbook_pro",
    ]);
    expect(devices["jerred_macbook_pro"]?.["name"]).toBe(
      "Jerred\u{2019}s MacBook Pro",
    );

    const capabilities = config.resource["apple_bundle_id_capability"] ?? {};
    expect(Object.keys(capabilities).toSorted()).toEqual([
      "facet_ios_app_groups",
      "facet_ios_share_extension_app_groups",
      "facet_ios_widget_app_groups",
      "facet_watch_app_groups",
      "facet_watch_widgets_app_groups",
      "hkctl_homekit",
    ]);

    expect(Object.keys(config.resource["apple_beta_group"] ?? {})).toEqual([
      "facet_ios_development",
    ]);
    expect(Object.keys(config.resource["apple_beta_tester"] ?? {})).toEqual([
      "facet_ios_tester_jerred",
    ]);
    expect(
      Object.keys(config.resource["apple_age_rating_declaration"] ?? {}),
    ).toEqual(["facet_ios_age_rating"]);
    expect(
      Object.keys(config.resource["apple_xcode_cloud_workflow"] ?? {}),
    ).toEqual(["facet_ios_xc_workflow_archive_ios"]);
    expect(Object.keys(config.resource["apple_app_metadata"] ?? {})).toEqual([
      "facet_ios_metadata",
    ]);

    expect(Object.keys(config.data ?? {}).toSorted()).toEqual([
      "apple_certificates",
      "apple_devices",
      "apple_profiles",
    ]);
    expect(Object.keys(config.check ?? {}).toSorted()).toEqual([
      "no_legacy_g1_developer_id_certificates",
      "provisioning_profiles_active",
      "signing_certificates_not_expiring_soon",
    ]);

    const importedAddresses = (config.import ?? []).map((entry) => entry.to);
    expect(importedAddresses).toContain("apple_bundle_id.facet_ios");
    expect(importedAddresses).toContain("apple_bundle_id.hkctl");
    expect(importedAddresses).toContain("apple_device.jerred_ipad_pro");
    expect(importedAddresses).toContain("apple_device.jerred_macbook_pro");
    expect(importedAddresses).toContain("apple_device.jerred_iphone");
    expect(importedAddresses).toContain(
      "apple_bundle_id_capability.facet_ios_app_groups",
    );
    expect(importedAddresses).toContain(
      "apple_beta_group.facet_ios_development",
    );
    expect(importedAddresses).toContain(
      "apple_beta_tester.facet_ios_tester_jerred",
    );
    expect(importedAddresses).toContain(
      "apple_age_rating_declaration.facet_ios_age_rating",
    );
    expect(importedAddresses).toContain(
      "apple_xcode_cloud_workflow.facet_ios_xc_workflow_archive_ios",
    );
    expect(importedAddresses).toContain(
      "apple_app_metadata.facet_ios_metadata",
    );
  });

  test("apple-portal stack uses web_session mode, enforces AES-GCM encryption, and binds App Groups and Xcode Cloud webhook", async () => {
    const config = await assertEncryptedAppleProvider("apple-portal", {
      auth_mode: "web_session",
      team_id: APPLE_APPS.teamId,
      apple_id: "${var.apple_id}",
      cloudkit_management_token: "${var.cloudkit_management_token}",
    });

    const appGroups = config.resource["apple_app_group"] ?? {};
    expect(Object.keys(appGroups)).toEqual(["tasksforobsidian"]);
    expect(appGroups["tasksforobsidian"]?.["lifecycle"]).toEqual({
      prevent_destroy: true,
    });

    const bindings = config.resource["apple_bundle_id_app_groups"] ?? {};
    expect(Object.keys(bindings).toSorted()).toEqual([
      "facet_ios_app_groups",
      "facet_ios_share_extension_app_groups",
      "facet_ios_widget_app_groups",
      "facet_watch_app_groups",
      "facet_watch_widgets_app_groups",
    ]);

    const webhooks = config.resource["apple_xcode_cloud_webhook"] ?? {};
    expect(webhooks["facet_ios_xc_webhook"]).toMatchObject({
      product_id: "98D77B20-0714-4B60-BFC4-79B4948CAE89",
      name: "PagerDuty",
      url: "https://xcode-cloud-webhook.sjer.red/hook/${var.xcode_cloud_webhook_token}",
      enabled: true,
    });
    expect(config.import).toContainEqual({
      to: "apple_xcode_cloud_webhook.facet_ios_xc_webhook",
      id: "98D77B20-0714-4B60-BFC4-79B4948CAE89/00b1e2a5-b2b1-4085-91e6-ef698243c42c",
    });
  });
});
