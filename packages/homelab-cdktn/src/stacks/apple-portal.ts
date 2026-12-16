import type { Construct } from "constructs";
import { Fn, TerraformVariable } from "cdktn";
import { APPLE_APPS, type AppleAppsRegistry } from "homelab/src/apple-apps.ts";
import { AppGroup } from "#generated/providers/apple/app-group/index.ts";
import { BundleIdAppGroups } from "#generated/providers/apple/bundle-id-app-groups/index.ts";
import { BundleIdIcloudContainers } from "#generated/providers/apple/bundle-id-icloud-containers/index.ts";
import { CloudkitSchema } from "#generated/providers/apple/cloudkit-schema/index.ts";
import { IcloudContainer } from "#generated/providers/apple/icloud-container/index.ts";
import { PortalBundleIdCapability } from "#generated/providers/apple/portal-bundle-id-capability/index.ts";
import { AppleProvider } from "#generated/providers/apple/provider/index.ts";
import { XcodeCloudEnvVar } from "#generated/providers/apple/xcode-cloud-env-var/index.ts";
import { XcodeCloudWebhook } from "#generated/providers/apple/xcode-cloud-webhook/index.ts";
import { encryptStateAndPlans } from "#src/encryption.ts";
import { HomelabStack, pinnedProviderVersion } from "#src/homelab-stack.ts";
import { adopt, protect } from "#src/state-migrations.ts";

type BundleEntry = AppleAppsRegistry["bundleIds"][number];
type AppEntry = AppleAppsRegistry["apps"][number];

/**
 * Interactive 2FA Apple Developer Portal, CloudKit Console, and private Xcode
 * Cloud `/ci/api` resources synthesized from
 * `packages/homelab/src/apple-apps.json`.
 */
export class ApplePortalStack extends HomelabStack {
  constructor(scope: Construct) {
    super(scope, "apple-portal", {
      requiredVersion: ">= 1.11.0",
      providerConstraints: {
        apple: pinnedProviderVersion(
          "registry.opentofu.org/shepherdjerred/apple",
        ),
      },
    });

    encryptStateAndPlans(this, {
      description:
        "Passphrase for client-side AES-GCM encryption of the apple-portal OpenTofu state and saved plans.",
      errorMessage:
        "tofu_state_encryption_passphrase must be at least 16 characters.",
    });

    const webhookToken = this.configureProvider();
    const appGroupResources = this.addAppGroups();
    const containerResources = this.addICloudContainers();

    for (const bundle of APPLE_APPS.bundleIds) {
      this.addBundlePortalBindings(
        bundle,
        appGroupResources,
        containerResources,
      );
    }
    this.addCloudKitSchemas(containerResources);
    for (const app of APPLE_APPS.apps) {
      this.addXcodeCloudResources(app, webhookToken);
    }
  }

  private configureProvider(): TerraformVariable {
    const appleId = new TerraformVariable(this, "apple_id", {
      description:
        "Apple Account email authenticated via `asc web auth login`. Set via TF_VAR_apple_id.",
      type: "string",
    });
    const webhookToken = new TerraformVariable(
      this,
      "xcode_cloud_webhook_token",
      {
        description:
          "Shared secret path token for https://xcode-cloud-webhook.sjer.red/hook/<token>. Set via TF_VAR_xcode_cloud_webhook_token.",
        type: "string",
        sensitive: true,
      },
    );
    const cloudkitToken = new TerraformVariable(
      this,
      "cloudkit_management_token",
      {
        description:
          "Optional CloudKit management API token for .ckdb schema imports. Set via TF_VAR_cloudkit_management_token when CloudKit schemas are configured.",
        type: "string",
        sensitive: true,
        default: "",
      },
    );

    new AppleProvider(this, "apple", {
      authMode: "web_session",
      teamId: APPLE_APPS.teamId,
      appleId: appleId.stringValue,
      cloudkitManagementToken: cloudkitToken.stringValue,
    });
    return webhookToken;
  }

  private addAppGroups(): Map<string, AppGroup> {
    const resources = new Map<string, AppGroup>();
    for (const group of APPLE_APPS.appGroups) {
      const resource = new AppGroup(this, group.key, {
        identifier: group.identifier,
        name: group.name,
      });
      if (group.importId === undefined) {
        protect(resource);
      } else {
        adopt(resource, group.importId);
      }
      resources.set(group.identifier, resource);
    }
    return resources;
  }

  private addICloudContainers(): Map<string, IcloudContainer> {
    const resources = new Map<string, IcloudContainer>();
    for (const container of APPLE_APPS.icloudContainers) {
      const resource = new IcloudContainer(this, container.key, {
        identifier: container.identifier,
        name: container.name,
      });
      // Apple permanently forbids deleting iCloud containers.
      if (container.importId === undefined) {
        protect(resource);
      } else {
        adopt(resource, container.importId);
      }
      resources.set(container.identifier, resource);
    }
    return resources;
  }

  private addBundlePortalBindings(
    bundle: BundleEntry,
    appGroupResources: Map<string, AppGroup>,
    containerResources: Map<string, IcloudContainer>,
  ): void {
    if (bundle.appGroups.length > 0) {
      const deps = bundle.appGroups.flatMap((id) => {
        const found = appGroupResources.get(id);
        return found === undefined ? [] : [found];
      });
      const binding = new BundleIdAppGroups(this, `${bundle.key}_app_groups`, {
        bundleIdentifier: bundle.identifier,
        appGroupIdentifiers: [...bundle.appGroups],
        dependsOn: deps,
      });
      if (bundle.importId !== undefined) {
        binding.importFrom(bundle.identifier);
      }
    }

    if (bundle.icloudContainers.length > 0) {
      const deps = bundle.icloudContainers.flatMap((id) => {
        const found = containerResources.get(id);
        return found === undefined ? [] : [found];
      });
      const binding = new BundleIdIcloudContainers(
        this,
        `${bundle.key}_icloud_containers`,
        {
          bundleIdentifier: bundle.identifier,
          containerIdentifiers: [...bundle.icloudContainers],
          dependsOn: deps,
        },
      );
      if (bundle.importId !== undefined) {
        binding.importFrom(bundle.identifier);
      }
    }

    for (const cap of bundle.portalCapabilities) {
      const capResource = new PortalBundleIdCapability(
        this,
        `${bundle.key}_portal_${cap.capabilityId.toLowerCase()}`,
        {
          bundleIdentifier: bundle.identifier,
          capabilityId: cap.capabilityId,
          ...(cap.associationsJson === undefined
            ? {}
            : { associationsJson: cap.associationsJson }),
        },
      );
      if (cap.importId !== undefined) {
        capResource.importFrom(cap.importId);
      }
    }
  }

  private addCloudKitSchemas(
    containerResources: Map<string, IcloudContainer>,
  ): void {
    for (const ckSchema of APPLE_APPS.cloudkitSchemas) {
      const containerDep = containerResources.get(ckSchema.containerIdentifier);
      const resource = new CloudkitSchema(this, ckSchema.key, {
        containerIdentifier: ckSchema.containerIdentifier,
        schemaCkdb: Fn.file(
          `\${path.module}/../../../../${ckSchema.schemaFile}`,
        ),
        allowDeletions: ckSchema.allowDeletions,
        deployToProduction: ckSchema.deployToProduction,
        failOnBreaking: ckSchema.failOnBreaking,
        ...(containerDep === undefined ? {} : { dependsOn: [containerDep] }),
      });
      protect(resource);
    }
  }

  private addXcodeCloudResources(
    app: AppEntry,
    webhookToken: TerraformVariable,
  ): void {
    const xc = app.xcodeCloud;
    if (xc === undefined) return;

    for (const envVar of xc.envVars) {
      new XcodeCloudEnvVar(this, `${app.key}_xc_env_${envVar.key}`, {
        productId: xc.productId,
        name: envVar.name,
        value: envVar.value,
        isSecret: envVar.isSecret,
        isLocked: envVar.isLocked,
        ...(envVar.workflowIds.length === 0
          ? {}
          : { workflowIds: [...envVar.workflowIds] }),
      });
    }

    if (xc.webhookHostname !== undefined && xc.webhookName !== undefined) {
      const webhook = new XcodeCloudWebhook(this, `${app.key}_xc_webhook`, {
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
}
