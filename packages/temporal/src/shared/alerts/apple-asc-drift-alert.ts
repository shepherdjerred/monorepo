import type { AlertmanagerAlert } from "#lib/alertmanager.ts";

export const APPLE_ASC_DRIFT_ALERT_TTL_MS = 48 * 60 * 60 * 1000;

export type AppleAscCapabilityDrift = {
  readonly bundleId: string;
  readonly capability: string;
};

export type AppleAscBundleIdDriftSummary = {
  readonly missingBundleIds: readonly string[];
  readonly missingCapabilities: readonly AppleAscCapabilityDrift[];
  readonly unexpectedCapabilities: readonly AppleAscCapabilityDrift[];
  readonly totalDriftCount: number;
};

// Apple enables these on every explicit App ID at registration and never lets
// them be removed, so they are not drift from packages/homelab/src/apple-apps.json.
export const APPLE_IMPLICIT_CAPABILITIES: ReadonlySet<string> = new Set([
  "IN_APP_PURCHASE",
]);

export function diffCapabilitySets(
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

function formatList(items: readonly string[]): string {
  return items.length === 0 ? "none" : items.join(", ");
}

function formatCapabilities(items: readonly AppleAscCapabilityDrift[]): string {
  return formatList(items.map((item) => `${item.bundleId}:${item.capability}`));
}

export function buildAppleAscDriftAlert(
  drift: AppleAscBundleIdDriftSummary,
  now: Date,
): AlertmanagerAlert {
  const hasDrift = drift.totalDriftCount > 0;
  const startsAt = now.toISOString();
  const summary = hasDrift
    ? `App Store Connect Bundle ID / capability drift detected (${String(drift.totalDriftCount)} item(s))`
    : "App Store Connect Bundle IDs and capabilities match apple-apps.json";
  const description = hasDrift
    ? [
        "Live App Store Connect Bundle IDs or capabilities diverge from packages/homelab/src/apple-apps.json.",
        `Missing declared Bundle IDs: ${formatList(drift.missingBundleIds)}`,
        `Missing declared capabilities: ${formatCapabilities(drift.missingCapabilities)}`,
        `Unexpected live capabilities: ${formatCapabilities(drift.unexpectedCapabilities)}`,
        "Reconcile with the apple OpenTofu stack or update packages/homelab/src/apple-apps.json.",
      ].join("\n")
    : "Live App Store Connect Bundle IDs and capabilities are aligned with packages/homelab/src/apple-apps.json.";

  return {
    labels: {
      alertname: "AppleAscBundleIdDrift",
      severity: "warning",
      service: "apple-asc",
    },
    annotations: {
      summary,
      description,
      message: description,
    },
    startsAt,
    endsAt: new Date(
      now.getTime() + (hasDrift ? APPLE_ASC_DRIFT_ALERT_TTL_MS : 0),
    ).toISOString(),
  };
}
