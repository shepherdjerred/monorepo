import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

/**
 * The `apple-asc-audit-daily` Temporal Schedule runs once per day at 14:00 UTC
 * and publishes `apple_*` gauges from the infra worker.
 */
export const APPLE_ASC_ALERT_FOR = "1h";
export const APPLE_ASC_AUDIT_STALE_SECONDS = 36 * 3600;
/**
 * An infra-worker restart clears in-memory gauges until the next daily run at
 * 14:00 UTC. Holding the stale alert for 25h prevents restart noise while still
 * alerting if the daily Schedule stops reporting.
 */
export const APPLE_ASC_AUDIT_STALE_FOR = "25h";

// A worker rollout briefly exposes two pods' series for the same audit, and a
// freshly restarted pod initializes gauges at 0 before its first daily audit.
// Require a positive audit timestamp and keep only the newest pod so uninitialized
// or superseded pods cannot raise false alerts or mask their successor.
const NEWEST_RUN =
  "apple_asc_audit_last_run_timestamp_seconds > 0 and apple_asc_audit_last_run_timestamp_seconds == on() group_left max(apple_asc_audit_last_run_timestamp_seconds)";

export const APPLE_CERTIFICATE_EXPIRING_SOON_EXPR = `apple_certificate_min_days_until_expiry < 30 and on(namespace, pod) (apple_certificate_expiring_soon_count > 0) and on(namespace, pod) (${NEWEST_RUN})`;
export const APPLE_DEVELOPER_ID_G1_CERT_PRESENT_EXPR = `apple_developer_id_g1_cert_count > 0 and on(namespace, pod) (${NEWEST_RUN})`;
export const APPLE_PROVISIONING_PROFILE_INVALID_EXPR = `apple_invalid_profiles_count > 0 and on(namespace, pod) (${NEWEST_RUN})`;
export const APPLE_ASC_BUNDLE_ID_DRIFT_EXPR = `apple_bundle_id_drift_count > 0 and on(namespace, pod) (${NEWEST_RUN})`;
export const APPLE_ASC_AUDIT_STALE_EXPR = `(time() - max(apple_asc_audit_last_run_timestamp_seconds) > ${String(APPLE_ASC_AUDIT_STALE_SECONDS)}) or absent(apple_asc_audit_last_run_timestamp_seconds)`;

export function getAppleAscRuleGroups(): PrometheusRuleSpecGroups[] {
  return [
    {
      name: "apple-asc",
      rules: [
        {
          alert: "AppleCertificateExpiringSoon",
          annotations: {
            summary: escapePrometheusTemplate(
              "Apple signing certificate expires in {{ $value | humanize }} days",
            ),
            description: escapePrometheusTemplate(
              "An active App Store Connect signing certificate expires in under 30 days (minimum remaining: {{ $value | humanize }} days). Rotate the certificate via the apple OpenTofu stack or Apple Developer Portal and update dependent CI/Xcode Cloud profiles.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            APPLE_CERTIFICATE_EXPIRING_SOON_EXPR,
          ),
          for: APPLE_ASC_ALERT_FOR,
          labels: { severity: "warning" },
        },
        {
          alert: "AppleDeveloperIdG1CertPresent",
          annotations: {
            summary: escapePrometheusTemplate(
              "{{ $value }} legacy G1 Apple Developer ID Application certificate(s) present",
            ),
            description: escapePrometheusTemplate(
              "App Store Connect still has {{ $value }} active legacy G1 DEVELOPER_ID_APPLICATION certificate(s) under the G1 Sub-CA expiring 2027-02-01. Replace them with DEVELOPER_ID_APPLICATION_G2 certificates and revoke the G1 certs.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            APPLE_DEVELOPER_ID_G1_CERT_PRESENT_EXPR,
          ),
          for: APPLE_ASC_ALERT_FOR,
          labels: { severity: "warning" },
        },
        {
          alert: "AppleProvisioningProfileInvalid",
          annotations: {
            summary: escapePrometheusTemplate(
              "{{ $value }} App Store Connect provisioning profile(s) are INVALID",
            ),
            description: escapePrometheusTemplate(
              "The daily App Store Connect audit found {{ $value }} provisioning profile(s) in INVALID state. Regenerate affected profiles via the apple OpenTofu stack or Xcode before the next signed build.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            APPLE_PROVISIONING_PROFILE_INVALID_EXPR,
          ),
          for: APPLE_ASC_ALERT_FOR,
          labels: { severity: "warning" },
        },
        {
          alert: "AppleAscBundleIdDrift",
          annotations: {
            summary: escapePrometheusTemplate(
              "App Store Connect Bundle ID / capability drift ({{ $value }} item(s))",
            ),
            description: escapePrometheusTemplate(
              "Live App Store Connect Bundle IDs or capabilities differ from packages/homelab/src/apple-apps.json ({{ $value }} drifted item(s)). Inspect the apple-asc-audit-daily Temporal workflow output and reconcile via the apple OpenTofu stack.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            APPLE_ASC_BUNDLE_ID_DRIFT_EXPR,
          ),
          for: APPLE_ASC_ALERT_FOR,
          labels: { severity: "warning" },
        },
        {
          alert: "AppleAscAuditStale",
          annotations: {
            summary: "Daily App Store Connect audit is not reporting",
            description: escapePrometheusTemplate(
              "No apple_asc_audit_last_run_timestamp_seconds observation has been published in over 36 hours, so certificate expirations, invalid profiles, and Bundle ID drift would go unnoticed. Inspect the apple-asc-audit-daily Schedule in the prod Temporal namespace and the infra worker.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            APPLE_ASC_AUDIT_STALE_EXPR,
          ),
          for: APPLE_ASC_AUDIT_STALE_FOR,
          labels: { severity: "warning" },
        },
      ],
    },
  ];
}
