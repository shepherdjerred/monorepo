import type { Construct } from "constructs";
import { TerraformOutput, TerraformVariable } from "cdktn";
import { APPLE_APPS, type AppleAppsRegistry } from "homelab/src/apple-apps.ts";
import { BundleIdCapability } from "#generated/providers/apple/bundle-id-capability/index.ts";
import { BundleId } from "#generated/providers/apple/bundle-id/index.ts";
import { DataAppleCertificates } from "#generated/providers/apple/data-apple-certificates/index.ts";
import { DataAppleDevices } from "#generated/providers/apple/data-apple-devices/index.ts";
import { DataAppleProfiles } from "#generated/providers/apple/data-apple-profiles/index.ts";
import { AppleProvider } from "#generated/providers/apple/provider/index.ts";
import { OnepasswordProvider } from "#generated/providers/onepassword/provider/index.ts";
import { encryptStateAndPlans } from "#src/encryption.ts";
import { HomelabStack, pinnedProviderVersion } from "#src/homelab-stack.ts";
import { adopt, forget, protect } from "#src/state-migrations.ts";
import {
  addOfficialAppResources,
  addOfficialTeamResources,
} from "#src/stacks/apple-official-helpers.ts";

type BundleEntry = AppleAppsRegistry["bundleIds"][number];

/**
 * Unattended official App Store Connect API (.p8 key, zero 2FA) resources for
 * all first-party monorepo Apple apps, synthesized from
 * `packages/homelab/src/apple-apps.json`.
 */
export class AppleStack extends HomelabStack {
  constructor(scope: Construct) {
    super(scope, "apple", {
      requiredVersion: ">= 1.11.0",
      providerConstraints: {
        apple: pinnedProviderVersion(
          "registry.opentofu.org/shepherdjerred/apple",
        ),
        onepassword: pinnedProviderVersion(
          "registry.opentofu.org/1password/onepassword",
        ),
      },
    });

    encryptStateAndPlans(this, {
      description:
        "Passphrase for client-side AES-GCM encryption of the apple OpenTofu state and saved plans.",
      errorMessage:
        "tofu_state_encryption_passphrase must be at least 16 characters.",
    });

    this.configureProviders();

    const bundleIds = new Map<string, BundleId>();
    for (const bundle of APPLE_APPS.bundleIds) {
      bundleIds.set(bundle.key, this.addBundleId(bundle));
    }

    // Brim QuotaBar macOS app was retired after llm-gateway + Hub /llm
    // superseded it. Stop managing the protected Bundle ID without deleting it.
    forget(this, "apple_bundle_id.brim_quotabar");
    // The original Iris binding pointed to Facet's tester ID. Keep the Facet
    // tester, and adopt Iris's app-specific membership under a new address.
    forget(this, "apple_beta_tester.iris_ios_tester_jerred");

    addOfficialTeamResources(this, APPLE_APPS, bundleIds);

    const secretVars = new Map<string, TerraformVariable>();
    for (const app of APPLE_APPS.apps) {
      if (app.appId === undefined) continue;
      addOfficialAppResources(this, app, secretVars);
    }

    this.addSigningInventoryAndChecks();
  }

  private configureProviders(): void {
    const issuerId = new TerraformVariable(this, "asc_issuer_id", {
      description:
        "App Store Connect API Key Issuer ID. Set via TF_VAR_asc_issuer_id.",
      type: "string",
    });
    const keyId = new TerraformVariable(this, "asc_key_id", {
      description: "App Store Connect API Key ID. Set via TF_VAR_asc_key_id.",
      type: "string",
    });
    const privateKey = new TerraformVariable(this, "asc_private_key", {
      description:
        "App Store Connect .p8 private key PEM contents. Set via TF_VAR_asc_private_key.",
      type: "string",
      sensitive: true,
    });

    new AppleProvider(this, "apple", {
      authMode: "api_key",
      teamId: APPLE_APPS.teamId,
      issuerId: issuerId.stringValue,
      keyId: keyId.stringValue,
      privateKey: privateKey.stringValue,
    });

    // Supplied via OP_SERVICE_ACCOUNT_TOKEN when minting certificates into 1Password.
    new OnepasswordProvider(this, "onepassword");
  }

  private addBundleId(bundle: BundleEntry): BundleId {
    const resource = new BundleId(this, bundle.key, {
      identifier: bundle.identifier,
      name: bundle.name,
      platform: bundle.platform,
    });
    if (bundle.importId === undefined) {
      protect(resource);
    } else {
      adopt(resource, bundle.importId);
    }

    for (const capability of bundle.capabilities) {
      const capResource = new BundleIdCapability(
        this,
        `${bundle.key}_${capability.type.toLowerCase()}`,
        {
          bundleId: resource.id,
          capabilityType: capability.type,
          ...(capability.settingsJson === undefined
            ? {}
            : { settingsJson: capability.settingsJson }),
        },
      );
      if (capability.importId !== undefined) {
        capResource.importFrom(capability.importId);
      }
    }
    return resource;
  }

  private addSigningInventoryAndChecks(): void {
    const certificates = new DataAppleCertificates(this, "certificates");
    const profiles = new DataAppleProfiles(this, "profiles");
    const devices = new DataAppleDevices(this, "devices");

    new TerraformOutput(this, "certificate_count", {
      description: "Number of active signing certificates on the team.",
      value: `\${length(${certificates.fqn}.certificates)}`,
    });
    new TerraformOutput(this, "profile_count", {
      description: "Number of provisioning profiles on the team.",
      value: `\${length(${profiles.fqn}.profiles)}`,
    });
    new TerraformOutput(this, "device_count", {
      description: "Number of registered Apple test devices on the team.",
      value: `\${length(${devices.fqn}.devices)}`,
    });

    this.addOverride("check", {
      signing_certificates_not_expiring_soon: {
        assert: {
          condition:
            "${length([for c in data.apple_certificates.certificates.certificates : c if c.days_until_expiry > 0 && c.days_until_expiry < 30]) == 0}",
          error_message:
            "One or more Apple signing certificates expire in under 30 days. Rotate them in Apple Developer Portal / Xcode.",
        },
      },
      provisioning_profiles_active: {
        assert: {
          condition:
            '${length([for p in data.apple_profiles.profiles.profiles : p if p.profile_state != "ACTIVE"]) == 0}',
          error_message:
            "One or more Apple provisioning profiles are INVALID or expired. Regenerate affected profiles before the next signed build.",
        },
      },
      no_legacy_g1_developer_id_certificates: {
        assert: {
          condition:
            '${length([for c in data.apple_certificates.certificates.certificates : c if c.certificate_type == "DEVELOPER_ID_APPLICATION"]) == 0}',
          error_message:
            "One or more Apple signing certificates use the legacy G1 DEVELOPER_ID_APPLICATION Sub-CA (expiring Feb 1, 2027). Replace them with DEVELOPER_ID_APPLICATION_G2 certificates.",
        },
      },
    });
  }
}
