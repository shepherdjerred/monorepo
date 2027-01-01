import { TerraformVariable } from "cdktn";
import { describe, expect, test } from "vitest";
import { APPLE_APPS, AppleAppsRegistrySchema } from "homelab/src/apple-apps.ts";
import { AppleProvider } from "#generated/providers/apple/provider/index.ts";
import { addOfficialAppResources } from "#src/stacks/apple-official-helpers.ts";
import { addPortalAppResources } from "#src/stacks/apple-portal-helpers.ts";
import { synthesizeStack } from "#src/testing.ts";

// Complete the registry with synthetic IDs to exercise both stacks before
// Xcode has assigned a product or workflow ID to a new account.
function connectedRegistry() {
  const source = APPLE_APPS.apps.find((app) => app.key === "iris_ios");
  if (source?.xcodeCloud === undefined)
    throw new Error("Missing Iris workflow");
  const iris = {
    ...source,
    appId: "1234567890",
    betaTesters: source.betaTesters.map((tester) => ({
      ...tester,
      importId: "1234567890/iris-tester-id",
    })),
    betaGroups: source.betaGroups.map((group) => ({
      ...group,
      importId: "1234567890/group-id",
    })),
    xcodeCloud: {
      ...source.xcodeCloud,
      productId: "product-id",
      workflows: source.xcodeCloud.workflows.map((workflow) => ({
        ...workflow,
        importId: "workflow-id",
        internalTesting: {
          ...workflow.internalTesting,
          archiveActionId: "d5bf7fa5-fa88-4d1d-841e-309f27a58b64",
        },
      })),
    },
  };
  return {
    ...APPLE_APPS,
    apps: [...APPLE_APPS.apps.filter((app) => app.key !== iris.key), iris],
  };
}

describe("Iris App Store Connect and Xcode Cloud", () => {
  test("adopts the same tester with only Iris memberships and gates internal archives on simulator tests", async () => {
    const app = AppleAppsRegistrySchema.parse(connectedRegistry()).apps.at(-1);
    if (app?.appId === undefined) throw new Error("Missing ASC app");
    const config = await synthesizeStack((stack) => {
      new AppleProvider(stack, "apple");
      addOfficialAppResources(stack, app, new Map());
      addPortalAppResources(
        stack,
        app,
        new Map([["iris_ios", "red.sjer.iris"]]),
        new TerraformVariable(stack, "webhook_token", { sensitive: true }),
      );
    });
    const resources = config.resource;
    expect(
      resources?.["apple_beta_group"]?.["iris_ios_development"],
    ).toMatchObject({
      app_id: app.appId,
      is_internal_group: true,
      public_link_enabled: false,
      has_access_to_all_builds: false,
    });
    expect(
      resources?.["apple_beta_tester"]?.["iris_ios_tester_jerred_internal"],
    ).toEqual({
      app_id: app.appId,
      email: "${apple_beta_tester.facet_ios_tester_jerred.email}",
      group_ids: ["${apple_beta_group.iris_ios_development.id}"],
      global_delete: false,
    });
    expect(config.import).toContainEqual({
      to: "apple_beta_tester.iris_ios_tester_jerred_internal",
      id: "1234567890/iris-tester-id",
    });
    const payload =
      resources?.["apple_xcode_cloud_workflow"]?.[
        "iris_ios_xc_workflow_test_and_archive"
      ]?.["payload_json"];
    if (typeof payload !== "string")
      throw new TypeError("Missing workflow payload");
    expect(JSON.parse(payload)).toMatchObject({
      data: {
        type: "ciWorkflows",
        id: "workflow-id",
        attributes: {
          containerFilePath: "packages/iris-ios/Iris.xcodeproj",
          branchStartCondition: {
            source: {
              isAllMatch: false,
              patterns: [{ pattern: "main", isPrefix: false }],
            },
            filesAndFoldersRule: {
              mode: "START_IF_ANY_FILE_MATCHES",
              matchers: [{ directory: "packages/iris-ios" }],
            },
          },
          manualBranchStartCondition: { source: { isAllMatch: true } },
          pullRequestStartCondition: null,
          scheduledStartCondition: null,
          tagStartCondition: null,
          actions: [
            {
              actionType: "TEST",
              scheme: "Iris",
              isRequiredToPass: true,
              testConfiguration: { testDestinations: [{ kind: "SIMULATOR" }] },
            },
            {
              actionType: "ARCHIVE",
              scheme: "Iris",
              isRequiredToPass: true,
              buildDistributionAudience: "INTERNAL_ONLY",
            },
          ],
        },
      },
    });
    const patch =
      resources?.["apple_xcode_cloud_workflow_extra"]?.[
        "iris_ios_xc_internal_test_and_archive"
      ]?.["patch_json"];
    if (typeof patch !== "string") throw new TypeError("Missing post-action");
    expect(JSON.parse(patch)).toMatchObject({
      xcode_version: { build: "latest:stable" },
      post_actions: [
        {
          type: "testFlight_internal",
          deployment_config: {
            archive_action_id: "d5bf7fa5-fa88-4d1d-841e-309f27a58b64",
            testflight_deployment_ids: {
              beta_group_ids: ["group-id"],
              beta_tester_ids: [],
            },
          },
        },
      ],
    });
    expect(
      resources?.["apple_xcode_cloud_webhook"]?.["iris_ios_xc_webhook"],
    ).toMatchObject({
      product_id: "product-id",
      enabled: true,
      url: "https://xcode-cloud-webhook.sjer.red/hook/${var.webhook_token}",
    });
  });

  test("rejects external groups and cross-app imports for an internal post-action", () => {
    const registry = connectedRegistry();
    const group = registry.apps.at(-1)?.betaGroups[0];
    if (group === undefined) throw new Error("Missing group");
    group.isInternalGroup = false;
    expect(AppleAppsRegistrySchema.safeParse(registry).success).toBe(false);
    group.isInternalGroup = true;
    group.importId = "9999999999/group-id";
    expect(AppleAppsRegistrySchema.safeParse(registry).success).toBe(false);
  });
});
