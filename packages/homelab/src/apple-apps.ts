/**
 * Authoritative declarative registry of every first-party Apple application,
 * Bundle ID, capability, App Group, iCloud container, CloudKit schema,
 * TestFlight group/tester, signing device/certificate/profile, and Xcode Cloud
 * integration owned by this monorepo.
 *
 * `packages/homelab-cdktn` synthesizes both the unattended `.p8` `apple` stack
 * and the interactive 2FA `apple-portal` stack from this file, and
 * `apple-manifest-sync.test.ts` cross-checks every entry against the live
 * XcodeGen `project.yml`, `Info.plist`, `*.entitlements`, and packaging files.
 */
import { z } from "zod";
import rawAppleApps from "./apple-apps.json" with { type: "json" };
import {
  ApiKeyEntrySchema,
  AppEntrySchema,
  AppGroupEntrySchema,
  BundleIDEntrySchema,
  CertificateEntrySchema,
  CloudKitKeyEntrySchema,
  CloudKitSchemaEntrySchema,
  CloudKitSubscriptionEntrySchema,
  CloudKitTokenEntrySchema,
  DeviceEntrySchema,
  ICloudContainerEntrySchema,
  IdentifierNameEntrySchema,
  ProfileEntrySchema,
  PushKeyEntrySchema,
  SandboxTesterEntrySchema,
  ServiceIdEntrySchema,
  SignInKeyEntrySchema,
  TeamIDSchema,
  UserEntrySchema,
  UserInvitationEntrySchema,
} from "./apple-apps-schemas.ts";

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

const BaseAppleAppsRegistrySchema = z.strictObject({
  schemaVersion: z.literal(1),
  teamId: TeamIDSchema,
  devices: z.array(DeviceEntrySchema).default([]),
  certificates: z.array(CertificateEntrySchema).default([]),
  profiles: z.array(ProfileEntrySchema).default([]),
  merchantIds: z.array(IdentifierNameEntrySchema).default([]),
  passTypeIds: z.array(IdentifierNameEntrySchema).default([]),
  users: z.array(UserEntrySchema).default([]),
  userInvitations: z.array(UserInvitationEntrySchema).default([]),
  appGroups: z.array(AppGroupEntrySchema),
  icloudContainers: z.array(ICloudContainerEntrySchema),
  cloudkitSchemas: z.array(CloudKitSchemaEntrySchema),
  cloudkitKeys: z.array(CloudKitKeyEntrySchema).default([]),
  cloudkitTokens: z.array(CloudKitTokenEntrySchema).default([]),
  cloudkitSubscriptions: z.array(CloudKitSubscriptionEntrySchema).default([]),
  pushKeys: z.array(PushKeyEntrySchema).default([]),
  signInKeys: z.array(SignInKeyEntrySchema).default([]),
  serviceIds: z.array(ServiceIdEntrySchema).default([]),
  websitePushIds: z.array(IdentifierNameEntrySchema).default([]),
  apiKeys: z.array(ApiKeyEntrySchema).default([]),
  sandboxTesters: z.array(SandboxTesterEntrySchema).default([]),
  bundleIds: z.array(BundleIDEntrySchema).min(1),
  apps: z.array(AppEntrySchema),
});

type BaseRegistry = z.infer<typeof BaseAppleAppsRegistrySchema>;

function validateCloudKitReferences(
  registry: BaseRegistry,
  containers: ReadonlySet<string>,
  ctx: z.RefinementCtx,
): void {
  const containerRefs = [
    ...registry.cloudkitSchemas.map((s) => ({
      kind: "CloudKit schema",
      id: s.containerIdentifier,
    })),
    ...registry.cloudkitKeys.map((k) => ({
      kind: "CloudKit key",
      id: k.containerIdentifier,
    })),
    ...registry.cloudkitTokens.map((t) => ({
      kind: "CloudKit token",
      id: t.containerIdentifier,
    })),
    ...registry.cloudkitSubscriptions.map((s) => ({
      kind: "CloudKit subscription",
      id: s.containerIdentifier,
    })),
  ];
  for (const ref of containerRefs) {
    if (!containers.has(ref.id)) {
      ctx.addIssue({
        code: "custom",
        message: `${ref.kind} references undeclared iCloud container ${ref.id}`,
      });
    }
  }
}

function validateProfileReferences(
  registry: BaseRegistry,
  bundleKeys: ReadonlySet<string>,
  deviceKeys: ReadonlySet<string>,
  ctx: z.RefinementCtx,
): void {
  for (const profile of registry.profiles) {
    checkDeclared(
      [profile.bundleIdKey],
      bundleKeys,
      (key) => `Profile ${profile.key} references unknown bundleIdKey ${key}`,
      ctx,
    );
    checkDeclared(
      profile.deviceKeys ?? [],
      deviceKeys,
      (key) => `Profile ${profile.key} references unknown deviceKey ${key}`,
      ctx,
    );
  }
}

function validateAppReferences(
  app: BaseRegistry["apps"][number],
  bundleKeys: ReadonlySet<string>,
  ctx: z.RefinementCtx,
): void {
  checkDeclared(
    [app.bundleIdKey],
    bundleKeys,
    (key) => `App ${app.key} references unknown bundleIdKey ${key}`,
    ctx,
  );
  const betaGroupKeys = new Set(app.betaGroups.map((g) => g.key));
  for (const tester of app.betaTesters) {
    checkDeclared(
      tester.groupKeys,
      betaGroupKeys,
      (key) =>
        `App ${app.key} beta tester ${tester.key} references unknown betaGroup key ${key}`,
      ctx,
    );
  }
  const subGroupKeys = new Set(app.subscriptionGroups.map((g) => g.key));
  for (const sub of app.subscriptions) {
    checkDeclared(
      [sub.groupKey],
      subGroupKeys,
      (key) =>
        `App ${app.key} subscription ${sub.key} references unknown subscriptionGroup key ${key}`,
      ctx,
    );
  }
}

export const AppleAppsRegistrySchema = BaseAppleAppsRegistrySchema.superRefine(
  (registry, ctx) => {
    const appGroups = new Set(registry.appGroups.map((g) => g.identifier));
    const containers = new Set(
      registry.icloudContainers.map((c) => c.identifier),
    );
    const bundleKeys = new Set(registry.bundleIds.map((b) => b.key));
    const deviceKeys = new Set(registry.devices.map((d) => d.key));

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

    validateCloudKitReferences(registry, containers, ctx);
    validateProfileReferences(registry, bundleKeys, deviceKeys, ctx);
    for (const app of registry.apps) {
      validateAppReferences(app, bundleKeys, ctx);
    }
  },
);

export type AppleAppsRegistry = z.infer<typeof AppleAppsRegistrySchema>;

export const APPLE_APPS: AppleAppsRegistry =
  AppleAppsRegistrySchema.parse(rawAppleApps);
