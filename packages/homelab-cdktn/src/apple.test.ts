import { describe, expect, test } from "vitest";
import { z } from "zod";
import { localProviderPin } from "homelab/scripts/tofu/local-providers.ts";
import { APPLE_APPS } from "homelab/src/apple-apps.ts";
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
  expect(config.terraform.encryption).toBeDefined();
  expect(config.provider["apple"]).toEqual([expectedProvider]);
  return config;
}

describe("apple OpenTofu stacks", () => {
  test("apple stack uses api_key mode, enforces AES-GCM state encryption, protects Bundle IDs, and defines signing checks", async () => {
    const config = await assertEncryptedAppleProvider("apple", {
      auth_mode: "api_key",
      team_id: APPLE_APPS.teamId,
      issuer_id: "${var.asc_issuer_id}",
      key_id: "${var.asc_key_id}",
      private_key: "${var.asc_private_key}",
    });

    const bundleIds = config.resource["apple_bundle_id"] ?? {};
    expect(Object.keys(bundleIds).toSorted()).toEqual(
      APPLE_APPS.bundleIds.map((b) => b.key).toSorted(),
    );
    for (const [key, body] of Object.entries(bundleIds)) {
      expect(body["lifecycle"], `apple_bundle_id.${key}`).toEqual({
        prevent_destroy: true,
      });
    }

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
    expect(Object.keys(config.resource["apple_app_metadata"] ?? {})).toEqual([
      "facet_ios_metadata",
    ]);

    expect(Object.keys(config.data ?? {}).toSorted()).toEqual([
      "apple_certificates",
      "apple_devices",
      "apple_profiles",
    ]);
    expect(Object.keys(config.check ?? {}).toSorted()).toEqual([
      "provisioning_profiles_active",
      "signing_certificates_not_expiring_soon",
    ]);

    const importedAddresses = (config.import ?? []).map((entry) => entry.to);
    expect(importedAddresses).toContain("apple_bundle_id.facet_ios");
    expect(importedAddresses).toContain("apple_bundle_id.hkctl");
    expect(importedAddresses).toContain(
      "apple_bundle_id_capability.facet_ios_app_groups",
    );
    expect(importedAddresses).toContain(
      "apple_beta_group.facet_ios_development",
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
      name: "Homelab Temporal Alertmanager",
      url: "https://xcode-cloud-webhook.sjer.red/hook/${var.xcode_cloud_webhook_token}",
      enabled: true,
    });
  });
});
