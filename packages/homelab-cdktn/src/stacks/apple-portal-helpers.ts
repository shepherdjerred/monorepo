import type { Construct } from "constructs";
import { Fn, type TerraformVariable } from "cdktn";
import {
  appleResourceId,
  type AppleAppsRegistry,
} from "homelab/src/apple-apps.ts";
import { ApiKey } from "#generated/providers/apple/api-key/index.ts";
import { AppPrivacy } from "#generated/providers/apple/app-privacy/index.ts";
import { AppSandboxEntitlements } from "#generated/providers/apple/app-sandbox-entitlements/index.ts";
import { App } from "#generated/providers/apple/app/index.ts";
import { CloudkitKey } from "#generated/providers/apple/cloudkit-key/index.ts";
import { CloudkitSubscription } from "#generated/providers/apple/cloudkit-subscription/index.ts";
import { CloudkitToken } from "#generated/providers/apple/cloudkit-token/index.ts";
import type { IcloudContainer } from "#generated/providers/apple/icloud-container/index.ts";
import { PushKey } from "#generated/providers/apple/push-key/index.ts";
import { SandboxTester } from "#generated/providers/apple/sandbox-tester/index.ts";
import { ServiceId } from "#generated/providers/apple/service-id/index.ts";
import { SignInKey } from "#generated/providers/apple/sign-in-key/index.ts";
import { WebsitePushId } from "#generated/providers/apple/website-push-id/index.ts";
import { XcodeCloudEnvVar } from "#generated/providers/apple/xcode-cloud-env-var/index.ts";
import { XcodeCloudSettings } from "#generated/providers/apple/xcode-cloud-settings/index.ts";
import { XcodeCloudWebhook } from "#generated/providers/apple/xcode-cloud-webhook/index.ts";
import { XcodeCloudWorkflowExtra } from "#generated/providers/apple/xcode-cloud-workflow-extra/index.ts";
import { onePasswordWrite } from "#src/onepassword.ts";
import {
  adoptOrProtect,
  canonicalJson,
  ensureSensitiveVariable,
  importIfPresent,
} from "#src/stacks/apple-shared.ts";

type AppEntry = AppleAppsRegistry["apps"][number];

function containerDependsOn(
  containers: ReadonlyMap<string, IcloudContainer>,
  containerIdentifier: string,
): { dependsOn?: IcloudContainer[] } {
  const dep = containers.get(containerIdentifier);
  return dep === undefined ? {} : { dependsOn: [dep] };
}

export function addPortalCloudKitResources(
  scope: Construct,
  registry: AppleAppsRegistry,
  containers: ReadonlyMap<string, IcloudContainer>,
  secretVars: Map<string, TerraformVariable>,
): void {
  for (const entry of registry.cloudkitKeys) {
    const { key, importId, onepasswordItemTitle, ...rest } = entry;
    const resource = new CloudkitKey(scope, `ck_key_${key}`, {
      ...rest,
      ...containerDependsOn(containers, entry.containerIdentifier),
    });
    importIfPresent(resource, importId);
    if (onepasswordItemTitle !== undefined) {
      onePasswordWrite(scope, `ck_key_${key}_op`, {
        title: onepasswordItemTitle,
        section: "cloudkit_key",
        fields: {
          key_id: resource.id,
          private_key_pem: resource.privateKeyPem,
          public_key_pem: resource.publicKeyPem,
        },
      });
    }
  }

  for (const entry of registry.cloudkitTokens) {
    const { key, importId, onepasswordItemTitle, allowedOrigins, ...rest } =
      entry;
    const resource = new CloudkitToken(scope, `ck_token_${key}`, {
      ...rest,
      ...(allowedOrigins === undefined
        ? {}
        : { allowedOrigins: [...allowedOrigins] }),
      ...containerDependsOn(containers, entry.containerIdentifier),
    });
    importIfPresent(resource, importId);
    if (onepasswordItemTitle !== undefined) {
      onePasswordWrite(scope, `ck_token_${key}_op`, {
        title: onepasswordItemTitle,
        section: "cloudkit_token",
        fields: { token_id: resource.id, token: resource.token },
      });
    }
  }

  addPortalCloudKitSubscriptions(scope, registry, containers, secretVars);
}

function addPortalCloudKitSubscriptions(
  scope: Construct,
  registry: AppleAppsRegistry,
  containers: ReadonlyMap<string, IcloudContainer>,
  secretVars: Map<string, TerraformVariable>,
): void {
  for (const entry of registry.cloudkitSubscriptions) {
    const keyVar = ensureSensitiveVariable(
      scope,
      secretVars,
      entry.privateKeyVarName,
      `CloudKit server-to-server private key PEM for subscription ${entry.key}.`,
    );
    const {
      key,
      importId,
      privateKeyVarName: _unused,
      firesOn,
      filters,
      ...rest
    } = entry;
    const resource = new CloudkitSubscription(scope, `ck_sub_${key}`, {
      ...rest,
      firesOn: [...firesOn],
      privateKeyPem: keyVar.stringValue,
      ...(filters === undefined ? {} : { filters: [...filters] }),
      ...containerDependsOn(containers, entry.containerIdentifier),
    });
    importIfPresent(resource, importId);
  }
}

export function addPortalKeysAndIdentifiers(
  scope: Construct,
  registry: AppleAppsRegistry,
  secretVars: Map<string, TerraformVariable>,
): void {
  for (const entry of registry.pushKeys) {
    const resource = new PushKey(scope, `push_key_${entry.key}`, {
      name: entry.name,
    });
    // The .p8 can only be downloaded once. Never replace a live signing
    // key as an incidental effect of changing its display name.
    adoptOrProtect(resource, entry.importId);
    if (entry.onepasswordItemTitle !== undefined) {
      const item = onePasswordWrite(scope, `push_key_${entry.key}_op`, {
        title: entry.onepasswordItemTitle,
        section: "push_key",
        fields: {
          key_id: resource.id,
          private_key_pem: resource.privateKeyPem,
        },
      });
      if (entry.vaultItemImportId !== undefined) {
        adoptOrProtect(item, entry.vaultItemImportId);
        // Apple cannot return the private material of an imported APNs key.
        item.addOverride("lifecycle.ignore_changes", ["section"]);
      }
    }
  }

  for (const entry of registry.signInKeys) {
    const resource = new SignInKey(scope, `sign_in_key_${entry.key}`, {
      name: entry.name,
      bundleId: entry.bundleId,
    });
    importIfPresent(resource, entry.importId);
    if (entry.onepasswordItemTitle !== undefined) {
      onePasswordWrite(scope, `sign_in_key_${entry.key}_op`, {
        title: entry.onepasswordItemTitle,
        section: "sign_in_key",
        fields: {
          key_id: resource.id,
          private_key_pem: resource.privateKeyPem,
        },
      });
    }
  }

  for (const entry of registry.serviceIds) {
    const { key, importId, domains, returnUrls, ...rest } = entry;
    const resource = new ServiceId(scope, `service_id_${key}`, {
      ...rest,
      ...(domains === undefined ? {} : { domains: [...domains] }),
      ...(returnUrls === undefined ? {} : { returnUrls: [...returnUrls] }),
    });
    adoptOrProtect(resource, importId);
  }

  for (const entry of registry.websitePushIds) {
    const { key, importId, ...rest } = entry;
    adoptOrProtect(
      new WebsitePushId(scope, `website_push_id_${key}`, rest),
      importId,
    );
  }

  addPortalApiKeysAndSandboxTesters(scope, registry, secretVars);
}

function addPortalApiKeysAndSandboxTesters(
  scope: Construct,
  registry: AppleAppsRegistry,
  secretVars: Map<string, TerraformVariable>,
): void {
  for (const entry of registry.apiKeys) {
    const { key, importId, onepasswordItemTitle, ...rest } = entry;
    const resource = new ApiKey(scope, `api_key_${key}`, rest);
    importIfPresent(resource, importId);
    if (onepasswordItemTitle !== undefined) {
      onePasswordWrite(scope, `api_key_${key}_op`, {
        title: onepasswordItemTitle,
        section: "api_key",
        fields: {
          key_id: resource.id,
          private_key_pem: resource.privateKeyPem,
        },
      });
    }
  }

  for (const entry of registry.sandboxTesters) {
    const { key, importId, passwordVarName, ...rest } = entry;
    const passwordVar = ensureSensitiveVariable(
      scope,
      secretVars,
      passwordVarName,
      `Sandbox tester password for ${entry.email}.`,
    );
    const resource = new SandboxTester(scope, `sandbox_tester_${key}`, {
      ...rest,
      password: passwordVar.stringValue,
    });
    importIfPresent(resource, importId);
  }
}

export function addPortalAppResources(
  scope: Construct,
  app: AppEntry,
  bundleIdentifierByKey: ReadonlyMap<string, string>,
  webhookToken: TerraformVariable,
): void {
  if (app.portalApp !== undefined) {
    const bundleIdentifier = bundleIdentifierByKey.get(app.bundleIdKey);
    if (bundleIdentifier === undefined) {
      throw new Error(`Unknown bundleIdKey ${app.bundleIdKey}`);
    }
    const { importId, taxConditions, ...rest } = app.portalApp;
    const resource = new App(scope, `${app.key}_portal_app`, {
      bundleId: bundleIdentifier,
      ...rest,
      ...(taxConditions === undefined
        ? {}
        : { taxConditions: [...taxConditions] }),
    });
    adoptOrProtect(resource, importId);
  }

  if (app.privacy !== undefined) {
    const { importId, declarationFile, ...rest } = app.privacy;
    const resource = new AppPrivacy(scope, `${app.key}_privacy`, {
      appId: app.appId,
      declarationJson: Fn.file(
        `\${path.module}/../../../../${declarationFile}`,
      ),
      ...rest,
    });
    importIfPresent(resource, importId);
  }

  if (app.sandboxEntitlements !== undefined) {
    const resource = new AppSandboxEntitlements(
      scope,
      `${app.key}_sandbox_entitlements`,
      {
        versionId: app.sandboxEntitlements.versionId,
        entitlements: { ...app.sandboxEntitlements.entitlements },
      },
    );
    importIfPresent(resource, app.sandboxEntitlements.importId);
  }

  addXcodeCloudPortalResources(scope, app, webhookToken);
}

function addXcodeCloudPortalResources(
  scope: Construct,
  app: AppEntry,
  webhookToken: TerraformVariable,
): void {
  const xc = app.xcodeCloud;
  if (xc?.productId == null) return;

  for (const envVar of xc.envVars) {
    const { key, workflowIds, ...rest } = envVar;
    new XcodeCloudEnvVar(scope, `${app.key}_xc_env_${key}`, {
      productId: xc.productId,
      ...rest,
      ...(workflowIds.length === 0 ? {} : { workflowIds: [...workflowIds] }),
    });
  }

  for (const extra of xc.workflowExtras) {
    const resource = new XcodeCloudWorkflowExtra(
      scope,
      `${app.key}_xc_wf_extra_${extra.key}`,
      {
        productId: xc.productId,
        workflowId: extra.workflowId,
        patchJson: canonicalJson(extra.patch),
      },
    );
    importIfPresent(resource, extra.importId);
  }

  for (const workflow of xc.workflows) {
    const testing = workflow.internalTesting;
    if (testing?.archiveActionId === undefined) continue;
    const groupId = appleResourceId(
      app.appId,
      app.betaGroups.find((group) => group.key === testing.groupKey)?.importId,
    );
    if (
      groupId === undefined ||
      groupId === "" ||
      workflow.importId === undefined
    ) {
      throw new Error(
        `Missing internal TestFlight group or workflow ID for ${app.key}`,
      );
    }
    // ASC stores TestFlight distribution outside the public workflow API.
    // Use the archive action's private ID, distinct from the workflow ID.
    const latest = { build: "latest:stable", name: "Latest Release" };
    new XcodeCloudWorkflowExtra(
      scope,
      `${app.key}_xc_internal_${workflow.key}`,
      {
        productId: xc.productId,
        workflowId: workflow.importId,
        patchJson: canonicalJson({
          xcode_version: latest,
          macos_version: latest,
          post_actions: [
            {
              id: testing.postActionId,
              name: "TestFlight Internal Testing - iOS",
              type: "testFlight_internal",
              deployment_config: {
                archive_action_id: testing.archiveActionId,
                testflight_deployment_ids: {
                  beta_group_ids: [groupId],
                  beta_tester_ids: [],
                },
              },
            },
          ],
        }),
      },
    );
  }

  addXcodeCloudSettingsAndWebhook(scope, app.key, xc, webhookToken);
}

function addXcodeCloudSettingsAndWebhook(
  scope: Construct,
  appKey: string,
  xc: Extract<AppEntry["xcodeCloud"], { productId: string }>,
  webhookToken: TerraformVariable,
): void {
  if (xc.settings !== undefined) {
    const resource = new XcodeCloudSettings(scope, `${appKey}_xc_settings`, {
      productId: xc.productId,
      ...(xc.settings.nextBuildNumber === undefined
        ? {}
        : { minNextBuildNumber: xc.settings.nextBuildNumber }),
      ...(xc.settings.versionAliases === undefined
        ? {}
        : {
            versionAliases: xc.settings.versionAliases.map((alias) => ({
              type: alias.aliasType,
              name: alias.name,
              buildAttribute: alias.build,
            })),
          }),
    });
    importIfPresent(resource, xc.settings.importId);
  }

  if (xc.webhookHostname !== undefined && xc.webhookName !== undefined) {
    const webhook = new XcodeCloudWebhook(scope, `${appKey}_xc_webhook`, {
      productId: xc.productId,
      name: xc.webhookName,
      url: `https://${xc.webhookHostname}/hook/${webhookToken.stringValue}`,
      enabled: true,
    });
    if (xc.webhookImportId !== undefined) {
      webhook.importFrom(`${xc.productId}/${xc.webhookImportId}`);
    }
  }
}
