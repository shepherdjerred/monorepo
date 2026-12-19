import { APPLE_APPS, type AppleAppsRegistry } from "homelab/src/apple-apps.ts";
import { createActivityObservability } from "#activities/activity-observability.ts";
import {
  createAlertmanagerPoster,
  type AlertPoster,
} from "#lib/alertmanager.ts";
import {
  ASC_API_BASE_URL,
  AscBundleIdSchema,
  AscCertificateSchema,
  AscProfileSchema,
  createAscJwt,
  fetchAscPaginated,
  type AscBundleId,
  type AscCertificate,
  type AscFetch,
  type AscIncludedResource,
  type AscProfile,
} from "#lib/apple-asc-client.ts";
import {
  appleAscMetrics,
  type AppleAscMetrics,
} from "#observability/apple/metrics-apple-asc.ts";
import {
  buildAppleAscDriftAlert,
  type AppleAscBundleIdDriftSummary,
  type AppleAscCapabilityDrift,
} from "#shared/alerts/apple-asc-drift-alert.ts";

const { jsonLog } = createActivityObservability(
  "apple-asc-audit",
  "appleAscAudit",
);

export const CERT_EXPIRING_SOON_DAYS = 30;
export const PROFILE_EXPIRING_SOON_DAYS = 30;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// Apple enables these on every explicit App ID at registration and never lets
// them be removed, so they are not drift from packages/homelab/src/apple-apps.json.
export const APPLE_IMPLICIT_CAPABILITIES: ReadonlySet<string> = new Set([
  "IN_APP_PURCHASE",
]);
const LEGACY_DEVELOPER_ID_G1_TYPE = "DEVELOPER_ID_APPLICATION";

export type ExpiringCertificateSummary = {
  readonly id: string;
  readonly name: string;
  readonly certificateType: string;
  readonly expirationDate: string;
  readonly daysUntilExpiry: number;
};

export type CertificateAuditSummary = {
  readonly totalActiveCount: number;
  readonly minDaysUntilExpiry: number | null;
  readonly expiringSoon: readonly ExpiringCertificateSummary[];
  readonly developerIdG1CertIds: readonly string[];
  readonly developerIdG1CertCount: number;
};

export type ProfileSummary = {
  readonly id: string;
  readonly name: string;
  readonly profileState: string;
  readonly profileType: string;
  readonly expirationDate: string | null;
  readonly daysUntilExpiry: number | null;
};

export type ProfileAuditSummary = {
  readonly totalCount: number;
  readonly invalidProfiles: readonly ProfileSummary[];
  readonly invalidProfilesCount: number;
  readonly expiringSoonProfiles: readonly ProfileSummary[];
  readonly expiringSoonProfilesCount: number;
};

export type AppleAscAuditReport = {
  readonly observedAt: string;
  readonly certificates: CertificateAuditSummary;
  readonly profiles: ProfileAuditSummary;
  readonly bundleIdDrift: AppleAscBundleIdDriftSummary;
};

function requiredEnv(
  name: string,
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): string {
  const value = env[name]?.trim();
  if (value === undefined || value.length === 0) {
    throw new Error(`${name} is required for the App Store Connect audit`);
  }
  return value;
}

function parseDaysUntilExpiry(
  expirationDate: string | null | undefined,
  nowMs: number,
): number | null {
  if (expirationDate === undefined || expirationDate === null) {
    return null;
  }
  const expiresAtMs = Date.parse(expirationDate);
  if (!Number.isFinite(expiresAtMs)) {
    return null;
  }
  return (expiresAtMs - nowMs) / MS_PER_DAY;
}

export function auditCertificates(
  certificates: readonly AscCertificate[],
  now: Date,
): CertificateAuditSummary {
  const nowMs = now.getTime();
  const activeCerts = certificates.filter(
    (cert) => cert.attributes.activated !== false,
  );

  let minDaysUntilExpiry: number | null = null;
  const expiringSoon: ExpiringCertificateSummary[] = [];
  const developerIdG1CertIds: string[] = [];

  for (const cert of activeCerts) {
    const certType = cert.attributes.certificateType ?? "UNKNOWN";
    if (certType === LEGACY_DEVELOPER_ID_G1_TYPE) {
      developerIdG1CertIds.push(cert.id);
    }

    const expirationDate = cert.attributes.expirationDate;
    const days = parseDaysUntilExpiry(expirationDate, nowMs);
    if (
      days === null ||
      expirationDate === undefined ||
      expirationDate === null
    ) {
      continue;
    }

    if (minDaysUntilExpiry === null || days < minDaysUntilExpiry) {
      minDaysUntilExpiry = days;
    }
    if (days < CERT_EXPIRING_SOON_DAYS) {
      expiringSoon.push({
        id: cert.id,
        name: cert.attributes.displayName ?? cert.attributes.name ?? cert.id,
        certificateType: certType,
        expirationDate,
        daysUntilExpiry: days,
      });
    }
  }

  expiringSoon.sort(
    (left, right) => left.daysUntilExpiry - right.daysUntilExpiry,
  );

  return {
    totalActiveCount: activeCerts.length,
    minDaysUntilExpiry,
    expiringSoon,
    developerIdG1CertIds: developerIdG1CertIds.toSorted(),
    developerIdG1CertCount: developerIdG1CertIds.length,
  };
}

export function auditProfiles(
  profiles: readonly AscProfile[],
  now: Date,
): ProfileAuditSummary {
  const nowMs = now.getTime();
  const invalidProfiles: ProfileSummary[] = [];
  const expiringSoonProfiles: ProfileSummary[] = [];

  for (const profile of profiles) {
    const state = profile.attributes.profileState ?? "UNKNOWN";
    const expirationDate = profile.attributes.expirationDate ?? null;
    const days = parseDaysUntilExpiry(expirationDate, nowMs);
    const summary: ProfileSummary = {
      id: profile.id,
      name: profile.attributes.name ?? profile.id,
      profileState: state,
      profileType: profile.attributes.profileType ?? "UNKNOWN",
      expirationDate,
      daysUntilExpiry: days,
    };

    if (state === "INVALID") {
      invalidProfiles.push(summary);
    }
    if (days !== null && days < PROFILE_EXPIRING_SOON_DAYS) {
      expiringSoonProfiles.push(summary);
    }
  }

  return {
    totalCount: profiles.length,
    invalidProfiles,
    invalidProfilesCount: invalidProfiles.length,
    expiringSoonProfiles,
    expiringSoonProfilesCount: expiringSoonProfiles.length,
  };
}

function indexIncludedCapabilities(
  includedResources: readonly AscIncludedResource[],
): Map<string, string> {
  const capabilityTypeById = new Map<string, string>();
  for (const resource of includedResources) {
    if (resource.type !== "bundleIdCapabilities") {
      continue;
    }
    const capabilityType = resource.attributes?.capabilityType;
    if (typeof capabilityType === "string") {
      capabilityTypeById.set(resource.id, capabilityType);
    }
  }
  return capabilityTypeById;
}

function mapLiveCapabilitiesByIdentifier(
  liveBundleIds: readonly AscBundleId[],
  capabilityTypeById: ReadonlyMap<string, string>,
): Map<string, Set<string>> {
  const liveByIdentifier = new Map<string, Set<string>>();
  for (const live of liveBundleIds) {
    const enabled = new Set<string>();
    for (const ref of live.relationships?.bundleIdCapabilities?.data ?? []) {
      const capabilityType = capabilityTypeById.get(ref.id);
      if (capabilityType !== undefined) {
        enabled.add(capabilityType);
      }
    }
    liveByIdentifier.set(live.attributes.identifier, enabled);
  }
  return liveByIdentifier;
}

function diffCapabilitySets(
  bundleId: string,
  declaredCaps: ReadonlySet<string>,
  liveCaps: ReadonlySet<string>,
): {
  missing: AppleAscCapabilityDrift[];
  unexpected: AppleAscCapabilityDrift[];
} {
  const missing = [...declaredCaps]
    .toSorted()
    .filter((cap) => !liveCaps.has(cap))
    .map((capability) => ({ bundleId, capability }));
  const unexpected = [...liveCaps]
    .toSorted()
    .filter(
      (cap) => !declaredCaps.has(cap) && !APPLE_IMPLICIT_CAPABILITIES.has(cap),
    )
    .map((capability) => ({ bundleId, capability }));
  return { missing, unexpected };
}

export function auditBundleIds(
  liveBundleIds: readonly AscBundleId[],
  includedResources: readonly AscIncludedResource[],
  registry: Pick<AppleAppsRegistry, "bundleIds"> = APPLE_APPS,
): AppleAscBundleIdDriftSummary {
  const capabilityTypeById = indexIncludedCapabilities(includedResources);
  const liveByIdentifier = mapLiveCapabilitiesByIdentifier(
    liveBundleIds,
    capabilityTypeById,
  );

  const missingBundleIds: string[] = [];
  const missingCapabilities: AppleAscCapabilityDrift[] = [];
  const unexpectedCapabilities: AppleAscCapabilityDrift[] = [];

  for (const declared of registry.bundleIds) {
    const liveCaps = liveByIdentifier.get(declared.identifier);
    if (liveCaps === undefined) {
      missingBundleIds.push(declared.identifier);
      continue;
    }
    const declaredCaps = new Set(declared.capabilities.map((cap) => cap.type));
    const diff = diffCapabilitySets(
      declared.identifier,
      declaredCaps,
      liveCaps,
    );
    missingCapabilities.push(...diff.missing);
    unexpectedCapabilities.push(...diff.unexpected);
  }

  missingBundleIds.sort();

  return {
    missingBundleIds,
    missingCapabilities,
    unexpectedCapabilities,
    totalDriftCount:
      missingBundleIds.length +
      missingCapabilities.length +
      unexpectedCapabilities.length,
  };
}

export type RunAppleAscAuditOptions = {
  readonly issuerId: string;
  readonly keyId: string;
  readonly privateKey: string;
  readonly alertmanagerUrl: string;
  readonly apiBaseUrl?: string;
  readonly registry?: Pick<AppleAppsRegistry, "bundleIds">;
  readonly fetchFn?: AscFetch;
  readonly metrics?: AppleAscMetrics;
  readonly postAlerts?: AlertPoster;
  readonly now?: () => Date;
};

export async function runAppleAscAuditActivity(
  options: RunAppleAscAuditOptions,
): Promise<AppleAscAuditReport> {
  const clock = options.now ?? (() => new Date());
  const now = clock();
  const baseUrl = (options.apiBaseUrl ?? ASC_API_BASE_URL).replace(/\/+$/u, "");
  const expectedOrigin = new URL(baseUrl).origin;
  const jwt = createAscJwt({
    issuerId: options.issuerId,
    keyId: options.keyId,
    privateKey: options.privateKey,
    nowSeconds: Math.floor(now.getTime() / 1000),
  });

  const [certsPage, profilesPage, bundleIdsPage] = await Promise.all([
    fetchAscPaginated({
      url: `${baseUrl}/certificates?limit=200`,
      jwt,
      itemSchema: AscCertificateSchema,
      ...(options.fetchFn === undefined ? {} : { fetchFn: options.fetchFn }),
      expectedOrigin,
    }),
    fetchAscPaginated({
      url: `${baseUrl}/profiles?limit=200`,
      jwt,
      itemSchema: AscProfileSchema,
      ...(options.fetchFn === undefined ? {} : { fetchFn: options.fetchFn }),
      expectedOrigin,
    }),
    fetchAscPaginated({
      url: `${baseUrl}/bundleIds?limit=200&include=bundleIdCapabilities`,
      jwt,
      itemSchema: AscBundleIdSchema,
      ...(options.fetchFn === undefined ? {} : { fetchFn: options.fetchFn }),
      expectedOrigin,
    }),
  ]);

  const completedAt = clock();
  const certificates = auditCertificates(certsPage.data, completedAt);
  const profiles = auditProfiles(profilesPage.data, completedAt);
  const bundleIdDrift = auditBundleIds(
    bundleIdsPage.data,
    bundleIdsPage.included,
    options.registry ?? APPLE_APPS,
  );

  const metrics = options.metrics ?? appleAscMetrics;
  metrics.record(
    {
      minDaysUntilExpiry: certificates.minDaysUntilExpiry,
      expiringSoonCertCount: certificates.expiringSoon.length,
      developerIdG1CertCount: certificates.developerIdG1CertCount,
      invalidProfilesCount: profiles.invalidProfilesCount,
      bundleIdDriftCount: bundleIdDrift.totalDriftCount,
    },
    completedAt,
  );

  const poster =
    options.postAlerts ?? createAlertmanagerPoster(options.alertmanagerUrl);
  await poster([buildAppleAscDriftAlert(bundleIdDrift, completedAt)]);

  const hasFindings =
    certificates.expiringSoon.length > 0 ||
    certificates.developerIdG1CertCount > 0 ||
    profiles.invalidProfilesCount > 0 ||
    profiles.expiringSoonProfilesCount > 0 ||
    bundleIdDrift.totalDriftCount > 0;

  jsonLog(
    hasFindings ? "warning" : "info",
    "Completed App Store Connect audit",
    {
      activeCertificates: certificates.totalActiveCount,
      minDaysUntilExpiry: certificates.minDaysUntilExpiry,
      expiringSoonCertificates: certificates.expiringSoon.length,
      developerIdG1CertCount: certificates.developerIdG1CertCount,
      invalidProfilesCount: profiles.invalidProfilesCount,
      expiringSoonProfilesCount: profiles.expiringSoonProfilesCount,
      bundleIdDriftCount: bundleIdDrift.totalDriftCount,
    },
  );

  return {
    observedAt: completedAt.toISOString(),
    certificates,
    profiles,
    bundleIdDrift,
  };
}

export async function auditAppleAsc(): Promise<AppleAscAuditReport> {
  return runAppleAscAuditActivity({
    issuerId: requiredEnv("ASC_ISSUER_ID"),
    keyId: requiredEnv("ASC_KEY_ID"),
    privateKey: requiredEnv("ASC_PRIVATE_KEY"),
    alertmanagerUrl: requiredEnv("ALERTMANAGER_URL"),
  });
}

export type AppleAscAuditActivities = typeof appleAscAuditActivities;

export const appleAscAuditActivities = {
  auditAppleAsc,
};
