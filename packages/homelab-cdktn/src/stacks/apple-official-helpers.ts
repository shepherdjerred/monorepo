import type { Construct } from "constructs";
import type { TerraformVariable } from "cdktn";
import type { AppleAppsRegistry } from "homelab/src/apple-apps.ts";
import { AccessibilityDeclaration } from "#generated/providers/apple/accessibility-declaration/index.ts";
import { AgeRatingDeclaration } from "#generated/providers/apple/age-rating-declaration/index.ts";
import { AppAvailability } from "#generated/providers/apple/app-availability/index.ts";
import { AppCategories } from "#generated/providers/apple/app-categories/index.ts";
import { AppMetadata } from "#generated/providers/apple/app-metadata/index.ts";
import { AppPriceSchedule } from "#generated/providers/apple/app-price-schedule/index.ts";
import { BetaAppLocalization } from "#generated/providers/apple/beta-app-localization/index.ts";
import { BetaAppReviewDetail } from "#generated/providers/apple/beta-app-review-detail/index.ts";
import { BetaGroup } from "#generated/providers/apple/beta-group/index.ts";
import { BetaLicenseAgreement } from "#generated/providers/apple/beta-license-agreement/index.ts";
import { BetaTester } from "#generated/providers/apple/beta-tester/index.ts";
import type { BundleId } from "#generated/providers/apple/bundle-id/index.ts";
import { Certificate } from "#generated/providers/apple/certificate/index.ts";
import { Device } from "#generated/providers/apple/device/index.ts";
import { Eula } from "#generated/providers/apple/eula/index.ts";
import { InAppPurchase } from "#generated/providers/apple/in-app-purchase/index.ts";
import { MerchantId } from "#generated/providers/apple/merchant-id/index.ts";
import { PassTypeId } from "#generated/providers/apple/pass-type-id/index.ts";
import { Profile } from "#generated/providers/apple/profile/index.ts";
import { SubscriptionGracePeriod } from "#generated/providers/apple/subscription-grace-period/index.ts";
import { SubscriptionGroup } from "#generated/providers/apple/subscription-group/index.ts";
import { Subscription } from "#generated/providers/apple/subscription/index.ts";
import { UserInvitation } from "#generated/providers/apple/user-invitation/index.ts";
import { User } from "#generated/providers/apple/user/index.ts";
import { Webhook } from "#generated/providers/apple/webhook/index.ts";
import { XcodeCloudWorkflow } from "#generated/providers/apple/xcode-cloud-workflow/index.ts";
import { onePasswordWrite } from "#src/onepassword.ts";
import { adopt } from "#src/state-migrations.ts";
import {
  adoptOrProtect,
  canonicalJson,
  ensureSensitiveVariable,
  importIfPresent,
  resolveTester,
} from "#src/stacks/apple-shared.ts";

type AppEntry = Extract<AppleAppsRegistry["apps"][number], { appId: string }>;

function requireFromMap<T>(
  map: ReadonlyMap<string, T>,
  key: string,
  kind: string,
): T {
  const found = map.get(key);
  if (found === undefined) {
    throw new Error(`Unknown ${kind} key: ${key}`);
  }
  return found;
}

export function addOfficialTeamResources(
  scope: Construct,
  registry: AppleAppsRegistry,
  bundleIds: ReadonlyMap<string, BundleId>,
): void {
  const devices = new Map<string, Device>();
  for (const entry of registry.devices) {
    const { key, importId, ...rest } = entry;
    const resource = new Device(scope, key, rest);
    adoptOrProtect(resource, importId);
    devices.set(key, resource);
  }

  for (const entry of registry.certificates) {
    const { key, importId, onepasswordItemTitle, ...rest } = entry;
    const resource = new Certificate(scope, `cert_${key}`, rest);
    importIfPresent(resource, importId);
    if (onepasswordItemTitle !== undefined) {
      onePasswordWrite(scope, `cert_${key}_op`, {
        title: onepasswordItemTitle,
        section: "certificate",
        fields: {
          certificate_der_base64: resource.certificateContent,
          private_key_pem: resource.privateKeyPem,
        },
      });
    }
  }

  for (const entry of registry.profiles) {
    const bundle = requireFromMap(bundleIds, entry.bundleIdKey, "bundleId");
    const deviceIds = entry.deviceKeys?.map(
      (deviceKey) => requireFromMap(devices, deviceKey, "device").id,
    );
    const resource = new Profile(scope, `profile_${entry.key}`, {
      name: entry.name,
      profileType: entry.profileType,
      bundleId: bundle.id,
      certificateIds: [...entry.certificateIds],
      ...(deviceIds === undefined ? {} : { deviceIds }),
    });
    importIfPresent(resource, entry.importId);
  }

  addOfficialIdentifiersAndUsers(scope, registry);
}

function addOfficialIdentifiersAndUsers(
  scope: Construct,
  registry: AppleAppsRegistry,
): void {
  for (const entry of registry.merchantIds) {
    const { key, importId, ...rest } = entry;
    adoptOrProtect(new MerchantId(scope, `merchant_${key}`, rest), importId);
  }

  for (const entry of registry.passTypeIds) {
    const { key, importId, ...rest } = entry;
    adoptOrProtect(new PassTypeId(scope, `pass_type_${key}`, rest), importId);
  }

  for (const entry of registry.users) {
    const { key, importId, roles, visibleAppIds, ...rest } = entry;
    const resource = new User(scope, `user_${key}`, {
      ...rest,
      roles: [...roles],
      ...(visibleAppIds === undefined
        ? {}
        : { visibleAppIds: [...visibleAppIds] }),
    });
    importIfPresent(resource, importId);
  }

  for (const entry of registry.userInvitations) {
    const { key, importId, roles, visibleAppIds, ...rest } = entry;
    const resource = new UserInvitation(scope, `user_invite_${key}`, {
      ...rest,
      roles: [...roles],
      ...(visibleAppIds === undefined
        ? {}
        : { visibleAppIds: [...visibleAppIds] }),
    });
    importIfPresent(resource, importId);
  }
}

export function addOfficialAppResources(
  scope: Construct,
  app: AppEntry,
  secretVars: Map<string, TerraformVariable>,
): void {
  const metadata = new AppMetadata(scope, `${app.key}_metadata`, {
    appId: app.appId,
    locale: app.primaryLocale,
    primaryLocale: app.primaryLocale,
  });
  adopt(metadata, `${app.appId}/${app.primaryLocale}`);

  addAppTestFlightResources(scope, app, secretVars);
  addAppStoreMetadataResources(scope, app);
  addAppCommerceAndAutomation(scope, app, secretVars);
}

function addAppTestFlightResources(
  scope: Construct,
  app: AppEntry,
  secretVars: Map<string, TerraformVariable>,
): void {
  const betaGroups = new Map<string, BetaGroup>();
  for (const group of app.betaGroups) {
    const { key, importId, ...rest } = group;
    const betaGroup = new BetaGroup(scope, `${app.key}_${key}`, {
      appId: app.appId,
      ...rest,
    });
    if (importId !== undefined) {
      adopt(betaGroup, importId);
    }
    betaGroups.set(key, betaGroup);
  }

  for (const tester of app.betaTesters) {
    const { key, importId, groupKeys, ...rest } = resolveTester(
      app.appId,
      tester,
    );
    const groupIds = groupKeys.map(
      (groupKey) => requireFromMap(betaGroups, groupKey, "betaGroup").id,
    );
    const resource = new BetaTester(scope, `${app.key}_tester_${key}`, {
      appId: app.appId,
      groupIds,
      ...rest,
    });
    importIfPresent(resource, importId);
  }

  for (const loc of app.betaAppLocalizations) {
    const { key, importId, ...rest } = loc;
    const resource = new BetaAppLocalization(
      scope,
      `${app.key}_beta_loc_${key}`,
      { appId: app.appId, ...rest },
    );
    importIfPresent(resource, importId);
  }

  addBetaReviewAndLicense(scope, app, secretVars);
}

function addBetaReviewAndLicense(
  scope: Construct,
  app: AppEntry,
  secretVars: Map<string, TerraformVariable>,
): void {
  const review = app.betaAppReviewDetail;
  if (review !== undefined) {
    const { importId, demoAccountPasswordVarName, ...rest } = review;
    const passwordVar =
      demoAccountPasswordVarName === undefined
        ? undefined
        : ensureSensitiveVariable(
            scope,
            secretVars,
            demoAccountPasswordVarName,
            `TestFlight review demo account password for ${app.key}.`,
          );
    const resource = new BetaAppReviewDetail(
      scope,
      `${app.key}_beta_review_detail`,
      {
        appId: app.appId,
        ...rest,
        ...(passwordVar === undefined
          ? {}
          : { demoAccountPassword: passwordVar.stringValue }),
      },
    );
    importIfPresent(resource, importId);
  }

  if (app.betaLicenseAgreement !== undefined) {
    const { importId, ...rest } = app.betaLicenseAgreement;
    const resource = new BetaLicenseAgreement(
      scope,
      `${app.key}_beta_license_agreement`,
      { appId: app.appId, ...rest },
    );
    importIfPresent(resource, importId);
  }
}

function addAppStoreMetadataResources(scope: Construct, app: AppEntry): void {
  if (app.ageRating !== undefined) {
    const { importId, flags, ...rest } = app.ageRating;
    const resource = new AgeRatingDeclaration(scope, `${app.key}_age_rating`, {
      appId: app.appId,
      ...rest,
      ...(flags === undefined ? {} : { flagsJson: canonicalJson(flags) }),
    });
    importIfPresent(resource, importId);
  }

  if (app.categories !== undefined) {
    const { importId, ...rest } = app.categories;
    const resource = new AppCategories(scope, `${app.key}_categories`, {
      appId: app.appId,
      ...rest,
    });
    importIfPresent(resource, importId);
  }

  if (app.eula !== undefined) {
    const { importId, territories, ...rest } = app.eula;
    const resource = new Eula(scope, `${app.key}_eula`, {
      appId: app.appId,
      ...rest,
      territories: [...territories],
    });
    importIfPresent(resource, importId);
  }

  addAccessibilityAvailabilityAndPricing(scope, app);
}

function addAccessibilityAvailabilityAndPricing(
  scope: Construct,
  app: AppEntry,
): void {
  for (const decl of app.accessibilityDeclarations) {
    const { key, importId, ...rest } = decl;
    const resource = new AccessibilityDeclaration(
      scope,
      `${app.key}_accessibility_${key}`,
      { appId: app.appId, ...rest },
    );
    importIfPresent(resource, importId);
  }

  if (app.availability !== undefined) {
    const { importId, territories, ...rest } = app.availability;
    const resource = new AppAvailability(scope, `${app.key}_availability`, {
      appId: app.appId,
      ...rest,
      ...(territories === undefined ? {} : { territories: [...territories] }),
    });
    importIfPresent(resource, importId);
  }

  if (app.priceSchedule !== undefined) {
    const { importId, ...rest } = app.priceSchedule;
    const resource = new AppPriceSchedule(scope, `${app.key}_price_schedule`, {
      appId: app.appId,
      ...rest,
    });
    importIfPresent(resource, importId);
  }
}

function addAppCommerceAndAutomation(
  scope: Construct,
  app: AppEntry,
  secretVars: Map<string, TerraformVariable>,
): void {
  const subGroups = new Map<string, SubscriptionGroup>();
  for (const group of app.subscriptionGroups) {
    const resource = new SubscriptionGroup(
      scope,
      `${app.key}_sub_group_${group.key}`,
      { appId: app.appId, referenceName: group.referenceName },
    );
    importIfPresent(resource, group.importId);
    subGroups.set(group.key, resource);
  }

  for (const sub of app.subscriptions) {
    const group = requireFromMap(subGroups, sub.groupKey, "subscriptionGroup");
    const { key, groupKey: _unused, importId, ...rest } = sub;
    const resource = new Subscription(scope, `${app.key}_sub_${key}`, {
      groupId: group.id,
      ...rest,
    });
    importIfPresent(resource, importId);
  }

  if (app.subscriptionGracePeriod !== undefined) {
    const { importId, ...rest } = app.subscriptionGracePeriod;
    const resource = new SubscriptionGracePeriod(
      scope,
      `${app.key}_sub_grace_period`,
      { appId: app.appId, ...rest },
    );
    importIfPresent(resource, importId);
  }

  for (const iap of app.inAppPurchases) {
    const { key, importId, ...rest } = iap;
    const resource = new InAppPurchase(scope, `${app.key}_iap_${key}`, {
      appId: app.appId,
      ...rest,
    });
    importIfPresent(resource, importId);
  }

  for (const wh of app.webhooks) {
    const { key, importId, secretVarName, events, ...rest } = wh;
    const secretVar = ensureSensitiveVariable(
      scope,
      secretVars,
      secretVarName,
      `Shared signing secret for App Store Connect webhook ${app.key}/${key}.`,
    );
    const resource = new Webhook(scope, `${app.key}_webhook_${key}`, {
      appId: app.appId,
      ...rest,
      events: [...events],
      secret: secretVar.stringValue,
    });
    importIfPresent(resource, importId);
  }

  if (app.xcodeCloud?.productId === null) return;
  for (const wf of app.xcodeCloud?.workflows ?? []) {
    // The ASC CLI accepts a JSON:API update document for the workflow
    // created by Xcode's initial repository connection.
    const payload =
      wf.internalTesting === undefined
        ? wf.payload
        : {
            data: {
              type: "ciWorkflows",
              id: wf.importId,
              attributes: wf.payload,
            },
          };
    const resource = new XcodeCloudWorkflow(
      scope,
      `${app.key}_xc_workflow_${wf.key}`,
      { payloadJson: canonicalJson(payload) },
    );
    importIfPresent(resource, wf.importId);
  }
}
