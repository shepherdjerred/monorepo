/**
 * Zod schemas for every declarative Apple resource family owned by this
 * monorepo, imported by `packages/homelab/src/apple-apps.ts`.
 */
import { z } from "zod";

export const TerraformKeySchema = z.string().regex(/^[a-z][a-z0-9_]*$/u);
export const TeamIDSchema = z.string().regex(/^[A-Z0-9]{10}$/u);
export const AppGroupIdentifierSchema = z
  .string()
  .regex(/^group\.[A-Za-z0-9.-]+$/u);
export const ICloudContainerIdentifierSchema = z
  .string()
  .regex(/^iCloud\.[A-Za-z0-9.-]+$/u);

const NonEmptyString = z.string().min(1);
const OptionalString = NonEmptyString.optional();
const PlatformSchema = z.enum(["IOS", "MAC_OS", "UNIVERSAL"]);
const CloudKitEnvironmentSchema = z.enum(["development", "production"]);

export const OfficialCapabilitySchema = z.strictObject({
  type: NonEmptyString,
  settingsJson: OptionalString,
  importId: OptionalString,
});

export const PortalCapabilitySchema = z.strictObject({
  capabilityId: NonEmptyString,
  associationsJson: OptionalString,
  settingsJson: OptionalString,
  parentBundleId: OptionalString,
  importId: OptionalString,
});

export const AppGroupEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  identifier: AppGroupIdentifierSchema,
  name: NonEmptyString,
  importId: OptionalString,
});

export const ICloudContainerEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  identifier: ICloudContainerIdentifierSchema,
  name: NonEmptyString,
  importId: OptionalString,
});

export const CloudKitSchemaEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  containerIdentifier: ICloudContainerIdentifierSchema,
  /** Repository-relative path to the authoritative `.ckdb` schema file. */
  schemaFile: NonEmptyString,
  allowDeletions: z.boolean().default(false),
  deployToProduction: z.boolean().default(false),
  failOnBreaking: z.boolean().default(true),
});

export const DeviceEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  name: NonEmptyString,
  udid: NonEmptyString,
  platform: PlatformSchema,
  status: z.enum(["ENABLED", "DISABLED"]).default("ENABLED"),
  importId: OptionalString,
});

export const CertificateEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  certificateType: NonEmptyString,
  commonName: OptionalString,
  passTypeId: OptionalString,
  merchantId: OptionalString,
  p12Encoding: z.enum(["modern", "legacy"]).optional(),
  activated: z.boolean().optional(),
  onepasswordItemTitle: OptionalString,
  importId: OptionalString,
});

export const ProfileEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  name: NonEmptyString,
  profileType: NonEmptyString,
  bundleIdKey: TerraformKeySchema,
  certificateIds: z.array(NonEmptyString).min(1),
  deviceKeys: z.array(TerraformKeySchema).optional(),
  importId: OptionalString,
});

export const IdentifierNameEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  identifier: NonEmptyString,
  name: NonEmptyString,
  importId: OptionalString,
});

export const UserEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  username: NonEmptyString,
  roles: z.array(NonEmptyString).min(1),
  allAppsVisible: z.boolean().optional(),
  provisioningAllowed: z.boolean().optional(),
  visibleAppIds: z.array(NonEmptyString).optional(),
  importId: OptionalString,
});

export const UserInvitationEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  email: NonEmptyString,
  firstName: NonEmptyString,
  lastName: NonEmptyString,
  roles: z.array(NonEmptyString).min(1),
  allAppsVisible: z.boolean().optional(),
  provisioningAllowed: z.boolean().optional(),
  visibleAppIds: z.array(NonEmptyString).optional(),
  importId: OptionalString,
});

export const CloudKitKeyEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  containerIdentifier: ICloudContainerIdentifierSchema,
  environment: CloudKitEnvironmentSchema,
  name: NonEmptyString,
  publicKeyPem: OptionalString,
  onepasswordItemTitle: OptionalString,
  importId: OptionalString,
});

export const CloudKitTokenEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  containerIdentifier: ICloudContainerIdentifierSchema,
  environment: CloudKitEnvironmentSchema,
  name: NonEmptyString,
  allowedOrigins: z.array(NonEmptyString).optional(),
  callbackUrl: z.url().optional(),
  onepasswordItemTitle: OptionalString,
  importId: OptionalString,
});

export const CloudKitSubscriptionEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  containerIdentifier: ICloudContainerIdentifierSchema,
  environment: CloudKitEnvironmentSchema,
  recordType: NonEmptyString,
  firesOn: z.array(NonEmptyString).min(1),
  filters: z.array(NonEmptyString).optional(),
  alertBody: OptionalString,
  sound: OptionalString,
  badge: z.boolean().optional(),
  contentAvailable: z.boolean().optional(),
  firesOnce: z.boolean().optional(),
  keyId: NonEmptyString,
  privateKeyVarName: TerraformKeySchema,
  importId: OptionalString,
});

export const PushKeyEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  name: NonEmptyString,
  onepasswordItemTitle: OptionalString,
  importId: OptionalString,
});

export const SignInKeyEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  name: NonEmptyString,
  bundleId: NonEmptyString,
  onepasswordItemTitle: OptionalString,
  importId: OptionalString,
});

export const ServiceIdEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  identifier: NonEmptyString,
  name: NonEmptyString,
  domains: z.array(NonEmptyString).optional(),
  returnUrls: z.array(z.url()).optional(),
  importId: OptionalString,
});

export const ApiKeyEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  name: NonEmptyString,
  role: OptionalString,
  onepasswordItemTitle: OptionalString,
  importId: OptionalString,
});

export const SandboxTesterEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  firstName: NonEmptyString,
  lastName: NonEmptyString,
  email: NonEmptyString,
  passwordVarName: TerraformKeySchema,
  territory: NonEmptyString,
  importId: OptionalString,
});

export const BundleIDEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  package: NonEmptyString,
  target: NonEmptyString,
  identifier: NonEmptyString,
  name: NonEmptyString,
  platform: PlatformSchema,
  importId: OptionalString,
  capabilities: z.array(OfficialCapabilitySchema),
  appGroups: z.array(AppGroupIdentifierSchema),
  icloudContainers: z.array(ICloudContainerIdentifierSchema),
  portalCapabilities: z.array(PortalCapabilitySchema),
});

const BetaGroupEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  name: NonEmptyString,
  isInternalGroup: z.boolean().default(false),
  hasAccessToAllBuilds: z.boolean().default(false),
  publicLinkEnabled: z.boolean().default(false),
  publicLinkLimitEnabled: z.boolean().default(false),
  publicLinkLimit: z.number().int().nonnegative().default(0),
  feedbackEnabled: z.boolean().default(true),
  importId: OptionalString,
});

export const BetaTesterEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  email: NonEmptyString,
  firstName: OptionalString,
  lastName: OptionalString,
  groupKeys: z.array(TerraformKeySchema).min(1),
  globalDelete: z.boolean().optional(),
  importId: OptionalString,
});

const BetaAppLocalizationEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  locale: z.string().min(2),
  description: z.string().optional(),
  feedbackEmail: z.string().optional(),
  marketingUrl: z.url().optional(),
  privacyPolicyUrl: z.url().optional(),
  importId: OptionalString,
});

const BetaAppReviewDetailEntrySchema = z.strictObject({
  contactEmail: OptionalString,
  contactFirstName: OptionalString,
  contactLastName: OptionalString,
  contactPhone: OptionalString,
  demoAccountName: OptionalString,
  demoAccountPasswordVarName: TerraformKeySchema.optional(),
  demoAccountRequired: z.boolean().optional(),
  notes: z.string().optional(),
  importId: OptionalString,
});

const BetaLicenseAgreementEntrySchema = z.strictObject({
  agreementText: NonEmptyString,
  importId: OptionalString,
});

const AgeRatingEntrySchema = z.strictObject({
  allNone: z.boolean().optional(),
  flags: z.record(z.string(), z.union([z.string(), z.boolean()])).optional(),
  importId: OptionalString,
});

const AppCategoriesEntrySchema = z.strictObject({
  primaryCategory: NonEmptyString,
  primarySubcategoryOne: OptionalString,
  primarySubcategoryTwo: OptionalString,
  secondaryCategory: OptionalString,
  secondarySubcategoryOne: OptionalString,
  secondarySubcategoryTwo: OptionalString,
  importId: OptionalString,
});

const EulaEntrySchema = z.strictObject({
  agreementText: NonEmptyString,
  territories: z.array(NonEmptyString).min(1),
  importId: OptionalString,
});

const AccessibilityDeclarationEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  deviceFamily: NonEmptyString,
  publish: z.boolean().optional(),
  supportsAudioDescriptions: z.boolean().optional(),
  supportsCaptions: z.boolean().optional(),
  supportsDarkInterface: z.boolean().optional(),
  supportsDifferentiateWithoutColorAlone: z.boolean().optional(),
  supportsLargerText: z.boolean().optional(),
  supportsReducedMotion: z.boolean().optional(),
  supportsSufficientContrast: z.boolean().optional(),
  supportsVoiceControl: z.boolean().optional(),
  supportsVoiceover: z.boolean().optional(),
  importId: OptionalString,
});

const AppAvailabilityEntrySchema = z.strictObject({
  available: z.boolean().optional(),
  availableInNewTerritories: z.boolean(),
  territories: z.array(NonEmptyString).optional(),
  importId: OptionalString,
});

const AppPriceScheduleEntrySchema = z.strictObject({
  baseTerritory: OptionalString,
  free: z.boolean().optional(),
  price: OptionalString,
  pricePointId: OptionalString,
  startDate: OptionalString,
  tier: z.number().int().nonnegative().optional(),
  importId: OptionalString,
});

const SubscriptionGroupEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  referenceName: NonEmptyString,
  importId: OptionalString,
});

const SubscriptionEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  groupKey: TerraformKeySchema,
  productId: NonEmptyString,
  referenceName: NonEmptyString,
  subscriptionPeriod: NonEmptyString,
  groupLevel: z.number().int().positive().optional(),
  familySharable: z.boolean().optional(),
  reviewNote: z.string().optional(),
  importId: OptionalString,
});

const SubscriptionGracePeriodEntrySchema = z.strictObject({
  optIn: z.boolean(),
  duration: OptionalString,
  renewalType: OptionalString,
  sandboxOptIn: z.boolean().optional(),
  importId: OptionalString,
});

const InAppPurchaseEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  productId: NonEmptyString,
  referenceName: NonEmptyString,
  type: NonEmptyString,
  familySharable: z.boolean().optional(),
  reviewNote: z.string().optional(),
  importId: OptionalString,
});

const WebhookEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  name: NonEmptyString,
  url: z.url(),
  events: z.array(NonEmptyString).min(1),
  enabled: z.boolean().optional(),
  secretVarName: TerraformKeySchema,
  importId: OptionalString,
});

export const PortalAppEntrySchema = z.strictObject({
  name: NonEmptyString,
  sku: NonEmptyString,
  primaryLocale: OptionalString,
  platform: OptionalString,
  version: OptionalString,
  companyName: OptionalString,
  distributionMethod: OptionalString,
  educationDiscount: OptionalString,
  iosAppOnMac: z.boolean().optional(),
  iosAppOnVisionPro: z.boolean().optional(),
  medicalDeviceDeclared: z.boolean().optional(),
  taxCategory: OptionalString,
  taxConditions: z.array(NonEmptyString).optional(),
  allowDelete: z.boolean().optional(),
  importId: OptionalString,
});

const AppPrivacyEntrySchema = z.strictObject({
  declarationFile: NonEmptyString,
  allowDeletes: z.boolean().optional(),
  publish: z.boolean().optional(),
  importId: OptionalString,
});

const AppSandboxEntitlementsEntrySchema = z.strictObject({
  versionId: NonEmptyString,
  entitlements: z.record(z.string(), z.string()),
  importId: OptionalString,
});

const XcodeCloudEnvVarEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  name: NonEmptyString,
  value: z.string(),
  isSecret: z.boolean().default(false),
  isLocked: z.boolean().default(false),
  workflowId: OptionalString,
  workflowIds: z.array(NonEmptyString).default([]),
});

export const XcodeCloudWorkflowEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  importId: OptionalString,
  payload: z.record(z.string(), z.unknown()),
});

const XcodeCloudWorkflowExtraEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  workflowId: NonEmptyString,
  patch: z.record(z.string(), z.unknown()),
  importId: OptionalString,
});

const XcodeCloudVersionAliasEntrySchema = z.strictObject({
  aliasType: NonEmptyString,
  name: NonEmptyString,
  build: NonEmptyString,
});

const XcodeCloudSettingsEntrySchema = z.strictObject({
  nextBuildNumber: z.number().int().positive().optional(),
  versionAliases: z.array(XcodeCloudVersionAliasEntrySchema).optional(),
  importId: OptionalString,
});

export const XcodeCloudEntrySchema = z.strictObject({
  productId: NonEmptyString,
  webhookHostname: OptionalString,
  webhookName: OptionalString,
  webhookImportId: OptionalString,
  envVars: z.array(XcodeCloudEnvVarEntrySchema).default([]),
  workflows: z.array(XcodeCloudWorkflowEntrySchema).default([]),
  workflowExtras: z.array(XcodeCloudWorkflowExtraEntrySchema).default([]),
  settings: XcodeCloudSettingsEntrySchema.optional(),
});

export const AppEntrySchema = z.strictObject({
  key: TerraformKeySchema,
  bundleIdKey: TerraformKeySchema,
  appId: NonEmptyString,
  primaryLocale: z.string().min(2),
  betaGroups: z.array(BetaGroupEntrySchema),
  betaTesters: z.array(BetaTesterEntrySchema).default([]),
  betaAppLocalizations: z.array(BetaAppLocalizationEntrySchema),
  betaAppReviewDetail: BetaAppReviewDetailEntrySchema.optional(),
  betaLicenseAgreement: BetaLicenseAgreementEntrySchema.optional(),
  ageRating: AgeRatingEntrySchema.optional(),
  categories: AppCategoriesEntrySchema.optional(),
  eula: EulaEntrySchema.optional(),
  accessibilityDeclarations: z
    .array(AccessibilityDeclarationEntrySchema)
    .default([]),
  availability: AppAvailabilityEntrySchema.optional(),
  priceSchedule: AppPriceScheduleEntrySchema.optional(),
  subscriptionGroups: z.array(SubscriptionGroupEntrySchema).default([]),
  subscriptions: z.array(SubscriptionEntrySchema).default([]),
  subscriptionGracePeriod: SubscriptionGracePeriodEntrySchema.optional(),
  inAppPurchases: z.array(InAppPurchaseEntrySchema).default([]),
  webhooks: z.array(WebhookEntrySchema).default([]),
  portalApp: PortalAppEntrySchema.optional(),
  privacy: AppPrivacyEntrySchema.optional(),
  sandboxEntitlements: AppSandboxEntitlementsEntrySchema.optional(),
  xcodeCloud: XcodeCloudEntrySchema.optional(),
});
