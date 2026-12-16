import { Gauge, type Registry } from "prom-client";
import { register } from "#observability/metrics.ts";

export type AppleAscMetricsSnapshot = {
  readonly minDaysUntilExpiry: number | null;
  readonly expiringSoonCertCount: number;
  readonly developerIdG1CertCount: number;
  readonly invalidProfilesCount: number;
  readonly bundleIdDriftCount: number;
};

/**
 * Create the App Store Connect audit gauge set against a specific Prometheus
 * registry. Call `record()` only after all three API reads succeed so partial
 * failures never publish half-updated numbers or advance the freshness gauge.
 */
export function createAppleAscMetrics(registry: Registry) {
  const certificateMinDaysUntilExpiry = new Gauge({
    name: "apple_certificate_min_days_until_expiry",
    help: "Minimum days until expiry across active App Store Connect signing certificates",
    registers: [registry],
  });

  const certificateExpiringSoonCount = new Gauge({
    name: "apple_certificate_expiring_soon_count",
    help: "Count of active App Store Connect signing certificates expiring in under 30 days",
    registers: [registry],
  });

  const developerIdG1CertCount = new Gauge({
    name: "apple_developer_id_g1_cert_count",
    help: "Count of active legacy G1 DEVELOPER_ID_APPLICATION certificates (non-G2, expiring 2027-02-01)",
    registers: [registry],
  });

  const invalidProfilesCount = new Gauge({
    name: "apple_invalid_profiles_count",
    help: "Count of App Store Connect provisioning profiles in INVALID state",
    registers: [registry],
  });

  const bundleIdDriftCount = new Gauge({
    name: "apple_bundle_id_drift_count",
    help: "Count of missing Bundle IDs or mismatched capabilities against packages/homelab/src/apple-apps.json",
    registers: [registry],
  });

  const lastRunTimestampSeconds = new Gauge({
    name: "apple_asc_audit_last_run_timestamp_seconds",
    help: "Unix timestamp (seconds) of the last completed App Store Connect audit run",
    registers: [registry],
  });

  return {
    certificateMinDaysUntilExpiry,
    certificateExpiringSoonCount,
    developerIdG1CertCount,
    invalidProfilesCount,
    bundleIdDriftCount,
    lastRunTimestampSeconds,
    record(snapshot: AppleAscMetricsSnapshot, now: Date): void {
      const nowSeconds = now.getTime() / 1000;
      if (!Number.isFinite(nowSeconds)) {
        throw new TypeError("Invalid App Store Connect audit timestamp");
      }

      certificateMinDaysUntilExpiry.reset();
      if (snapshot.minDaysUntilExpiry !== null) {
        certificateMinDaysUntilExpiry.set(snapshot.minDaysUntilExpiry);
      }
      certificateExpiringSoonCount.set(snapshot.expiringSoonCertCount);
      developerIdG1CertCount.set(snapshot.developerIdG1CertCount);
      invalidProfilesCount.set(snapshot.invalidProfilesCount);
      bundleIdDriftCount.set(snapshot.bundleIdDriftCount);
      lastRunTimestampSeconds.set(nowSeconds);
    },
  };
}

export type AppleAscMetrics = ReturnType<typeof createAppleAscMetrics>;

export const appleAscMetrics: AppleAscMetrics = createAppleAscMetrics(register);
