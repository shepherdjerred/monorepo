/**
 * Authoritative declarative registry of every first-party Apple application,
 * Bundle ID, capability, App Group, iCloud container, CloudKit schema,
 * TestFlight group, and Xcode Cloud integration owned by this monorepo.
 *
 * `packages/homelab-cdktn` synthesizes both the unattended `.p8` `apple` stack
 * and the interactive 2FA `apple-portal` stack from this file, and
 * `apple-manifest-sync.test.ts` cross-checks every entry against the live
 * XcodeGen `project.yml`, `Info.plist`, and `*.entitlements` files.
 */
import { z } from "zod";
import rawAppleApps from "./apple-apps.json" with { type: "json" };

const TerraformKeySchema = z.string().regex(/^[a-z][a-z0-9_]*$/u);
const TeamIDSchema = z.string().regex(/^[A-Z0-9]{10}$/u);
const AppGroupIdentifierSchema = z.string().regex(/^group\.[A-Za-z0-9.-]+$/u);
const ICloudContainerIdentifierSchema = z
  .string()
  .regex(/^iCloud\.[A-Za-z0-9.-]+$/u);

const OfficialCapabilitySchema = z.strictObject({
  type: z.string().min(1),
  settingsJson: z.string().min(1).optional(),
  importId: z.string().min(1).optional(),
});

const PortalCapabilitySchema = z.strictObject({
  capabilityId: z.string().min(1),
  associationsJson: z.string().min(1).optional(),
  importId: z.string().min(1).optional(),
});

const AppGroupEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  identifier: AppGroupIdentifierSchema,
  name: z.string().min(1),
  importId: z.string().min(1).optional(),
});

const ICloudContainerEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  identifier: ICloudContainerIdentifierSchema,
  name: z.string().min(1),
  importId: z.string().min(1).optional(),
});

const CloudKitSchemaEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  containerIdentifier: ICloudContainerIdentifierSchema,
  /** Repository-relative path to the authoritative `.ckdb` schema file. */
  schemaFile: z.string().min(1),
  allowDeletions: z.boolean().default(false),
  deployToProduction: z.boolean().default(false),
  failOnBreaking: z.boolean().default(true),
});

const BundleIDEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  package: z.string().min(1),
  target: z.string().min(1),
  identifier: z.string().min(1),
  name: z.string().min(1),
  platform: z.enum(["IOS", "MAC_OS", "UNIVERSAL"]),
  importId: z.string().min(1).optional(),
  capabilities: z.array(OfficialCapabilitySchema),
  appGroups: z.array(AppGroupIdentifierSchema),
  icloudContainers: z.array(ICloudContainerIdentifierSchema),
  portalCapabilities: z.array(PortalCapabilitySchema),
});

const BetaGroupEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  name: z.string().min(1),
  isInternalGroup: z.boolean().default(false),
  hasAccessToAllBuilds: z.boolean().default(false),
  publicLinkEnabled: z.boolean().default(false),
  publicLinkLimitEnabled: z.boolean().default(false),
  publicLinkLimit: z.number().int().nonnegative().default(0),
  feedbackEnabled: z.boolean().default(true),
  importId: z.string().min(1).optional(),
});

const BetaAppLocalizationEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  locale: z.string().min(2),
  description: z.string().optional(),
  feedbackEmail: z.string().optional(),
  marketingUrl: z.url().optional(),
  privacyPolicyUrl: z.url().optional(),
  importId: z.string().min(1).optional(),
});

const XcodeCloudEnvVarEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  name: z.string().min(1),
  value: z.string(),
  isSecret: z.boolean().default(false),
  isLocked: z.boolean().default(false),
  workflowIds: z.array(z.string().min(1)).default([]),
});

const XcodeCloudEntrySchema = z.strictObject({
  productId: z.string().min(1),
  webhookHostname: z.string().min(1).optional(),
  webhookName: z.string().min(1).optional(),
  webhookImportId: z.string().min(1).optional(),
  envVars: z.array(XcodeCloudEnvVarEntrySchema).default([]),
});

const AppEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  bundleIdKey: TerraformKeySchema,
  appId: z.string().min(1),
  primaryLocale: z.string().min(2),
  betaGroups: z.array(BetaGroupEntrySchema),
  betaAppLocalizations: z.array(BetaAppLocalizationEntrySchema),
  xcodeCloud: XcodeCloudEntrySchema.optional(),
});

function checkDeclared(
  values: readonly string[],
  allowed: ReadonlySet<string>,
  message: (value: string) => string,
  ctx: z.RefinementCtx,
): void {
  for (const value of values) {
    if (!allowed.has(value)) {
      ctx.addIssue({ code: "custom", message: message(value) });
    }
  }
}

export const AppleAppsRegistrySchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    teamId: TeamIDSchema,
    appGroups: z.array(AppGroupEntrySchema),
    icloudContainers: z.array(ICloudContainerEntrySchema),
    cloudkitSchemas: z.array(CloudKitSchemaEntrySchema),
    bundleIds: z.array(BundleIDEntrySchema).min(1),
    apps: z.array(AppEntrySchema),
  })
  .superRefine((registry, ctx) => {
    const appGroups = new Set(registry.appGroups.map((g) => g.identifier));
    const containers = new Set(
      registry.icloudContainers.map((c) => c.identifier),
    );
    const bundleKeys = new Set(registry.bundleIds.map((b) => b.key));

    for (const bundle of registry.bundleIds) {
      checkDeclared(
        bundle.appGroups,
        appGroups,
        (group) =>
          `Bundle ID ${bundle.identifier} references undeclared App Group ${group}`,
        ctx,
      );
      checkDeclared(
        bundle.icloudContainers,
        containers,
        (container) =>
          `Bundle ID ${bundle.identifier} references undeclared iCloud container ${container}`,
        ctx,
      );
    }

    checkDeclared(
      registry.cloudkitSchemas.map((s) => s.containerIdentifier),
      containers,
      (container) =>
        `CloudKit schema references undeclared iCloud container ${container}`,
      ctx,
    );
    checkDeclared(
      registry.apps.map((a) => a.bundleIdKey),
      bundleKeys,
      (key) => `App references unknown bundleIdKey ${key}`,
      ctx,
    );
  });

export type AppleAppsRegistry = z.infer<typeof AppleAppsRegistrySchema>;

export const APPLE_APPS: AppleAppsRegistry =
  AppleAppsRegistrySchema.parse(rawAppleApps);
