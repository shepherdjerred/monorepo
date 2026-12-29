import { expect, test } from "vitest";
import { alertExpression, expectPromqlAt5m } from "./promtool-fixture.ts";
import {
  APPLE_ASC_ALERT_FOR,
  APPLE_ASC_AUDIT_STALE_EXPR,
  APPLE_ASC_AUDIT_STALE_FOR,
  APPLE_ASC_AUDIT_STALE_SECONDS,
  APPLE_ASC_BUNDLE_ID_DRIFT_EXPR,
  APPLE_CERTIFICATE_EXPIRING_SOON_EXPR,
  APPLE_DEVELOPER_ID_G1_CERT_PRESENT_EXPR,
  APPLE_PROVISIONING_PROFILE_INVALID_EXPR,
  getAppleAscRuleGroups,
} from "./apple-asc.ts";

type AscObservation = {
  readonly pod?: string;
  readonly minDays?: number;
  readonly expiringSoonCount?: number;
  readonly g1Count?: number;
  readonly invalidProfiles?: number;
  readonly bundleIdDrift?: number;
  readonly timestamp?: number;
};

const constant = (value: number) => `${String(value)}+0x10`;

function series(observations: readonly AscObservation[]) {
  return observations.flatMap((obs) => {
    const labels = `namespace="temporal",pod="${obs.pod ?? "infra-worker-0"}"`;
    const rows: { series: string; values: string }[] = [
      {
        series: `apple_asc_audit_last_run_timestamp_seconds{${labels}}`,
        values: constant(obs.timestamp ?? 100),
      },
    ];
    if (obs.minDays !== undefined) {
      rows.push({
        series: `apple_certificate_min_days_until_expiry{${labels}}`,
        values: constant(obs.minDays),
      });
    }
    if (obs.expiringSoonCount !== undefined) {
      rows.push({
        series: `apple_certificate_expiring_soon_count{${labels}}`,
        values: constant(obs.expiringSoonCount),
      });
    }
    if (obs.g1Count !== undefined) {
      rows.push({
        series: `apple_developer_id_g1_cert_count{${labels}}`,
        values: constant(obs.g1Count),
      });
    }
    if (obs.invalidProfiles !== undefined) {
      rows.push({
        series: `apple_invalid_profiles_count{${labels}}`,
        values: constant(obs.invalidProfiles),
      });
    }
    if (obs.bundleIdDrift !== undefined) {
      rows.push({
        series: `apple_bundle_id_drift_count{${labels}}`,
        values: constant(obs.bundleIdDrift),
      });
    }
    return rows;
  });
}

async function expectEvaluated(
  observations: readonly AscObservation[],
  expectations: Readonly<
    Record<string, readonly { labels: string; value: number }[]>
  >,
) {
  await expectPromqlAt5m(series(observations), expectations);
}

test("ships annotated alerts wired to the exported PromQL expressions", () => {
  const rules = getAppleAscRuleGroups().flatMap((group) => group.rules ?? []);
  expect(rules.map((rule) => rule.alert)).toEqual([
    "AppleCertificateExpiringSoon",
    "AppleDeveloperIdG1CertPresent",
    "AppleProvisioningProfileInvalid",
    "AppleAscBundleIdDrift",
    "AppleAscAuditStale",
  ]);
  expect(alertExpression(rules, "AppleCertificateExpiringSoon")).toBe(
    APPLE_CERTIFICATE_EXPIRING_SOON_EXPR,
  );
  expect(alertExpression(rules, "AppleDeveloperIdG1CertPresent")).toBe(
    APPLE_DEVELOPER_ID_G1_CERT_PRESENT_EXPR,
  );
  expect(alertExpression(rules, "AppleProvisioningProfileInvalid")).toBe(
    APPLE_PROVISIONING_PROFILE_INVALID_EXPR,
  );
  expect(alertExpression(rules, "AppleAscBundleIdDrift")).toBe(
    APPLE_ASC_BUNDLE_ID_DRIFT_EXPR,
  );
  expect(alertExpression(rules, "AppleAscAuditStale")).toBe(
    APPLE_ASC_AUDIT_STALE_EXPR,
  );
  for (const rule of rules) {
    expect(rule.annotations?.["summary"]).toMatch(/\S/u);
    expect(rule.annotations?.["description"]).toMatch(/\S/u);
    expect(rule.labels).toEqual({ severity: "warning" });
  }
  expect(APPLE_ASC_ALERT_FOR).toBe("1h");
  expect(APPLE_ASC_AUDIT_STALE_FOR).toBe("25h");
  expect(APPLE_ASC_AUDIT_STALE_SECONDS).toBe(36 * 3600);
});

test("healthy App Store Connect metrics alert nothing", async () => {
  await expectEvaluated(
    [
      {
        minDays: 120,
        g1Count: 0,
        invalidProfiles: 0,
        bundleIdDrift: 0,
        timestamp: 100,
      },
    ],
    {
      [APPLE_CERTIFICATE_EXPIRING_SOON_EXPR]: [],
      [APPLE_DEVELOPER_ID_G1_CERT_PRESENT_EXPR]: [],
      [APPLE_PROVISIONING_PROFILE_INVALID_EXPR]: [],
      [APPLE_ASC_BUNDLE_ID_DRIFT_EXPR]: [],
      [APPLE_ASC_AUDIT_STALE_EXPR]: [],
    },
  );
});

test("each condition alerts on the newest infra-worker pod only", async () => {
  await expectEvaluated(
    [
      {
        pod: "infra-worker-old",
        minDays: 5,
        expiringSoonCount: 1,
        g1Count: 2,
        invalidProfiles: 3,
        bundleIdDrift: 4,
        timestamp: 100,
      },
      {
        pod: "infra-worker-new",
        minDays: 90,
        expiringSoonCount: 0,
        g1Count: 0,
        invalidProfiles: 0,
        bundleIdDrift: 0,
        timestamp: 200,
      },
    ],
    {
      [APPLE_CERTIFICATE_EXPIRING_SOON_EXPR]: [],
      [APPLE_DEVELOPER_ID_G1_CERT_PRESENT_EXPR]: [],
      [APPLE_PROVISIONING_PROFILE_INVALID_EXPR]: [],
      [APPLE_ASC_BUNDLE_ID_DRIFT_EXPR]: [],
    },
  );

  await expectEvaluated(
    [
      {
        pod: "infra-worker-old",
        minDays: 90,
        expiringSoonCount: 0,
        g1Count: 0,
        invalidProfiles: 0,
        bundleIdDrift: 0,
        timestamp: 100,
      },
      {
        pod: "infra-worker-new",
        minDays: 12,
        expiringSoonCount: 1,
        g1Count: 1,
        invalidProfiles: 2,
        bundleIdDrift: 3,
        timestamp: 200,
      },
    ],
    {
      [APPLE_CERTIFICATE_EXPIRING_SOON_EXPR]: [
        {
          labels:
            '{__name__="apple_certificate_min_days_until_expiry", namespace="temporal", pod="infra-worker-new"}',
          value: 12,
        },
      ],
      [APPLE_DEVELOPER_ID_G1_CERT_PRESENT_EXPR]: [
        {
          labels:
            '{__name__="apple_developer_id_g1_cert_count", namespace="temporal", pod="infra-worker-new"}',
          value: 1,
        },
      ],
      [APPLE_PROVISIONING_PROFILE_INVALID_EXPR]: [
        {
          labels:
            '{__name__="apple_invalid_profiles_count", namespace="temporal", pod="infra-worker-new"}',
          value: 2,
        },
      ],
      [APPLE_ASC_BUNDLE_ID_DRIFT_EXPR]: [
        {
          labels:
            '{__name__="apple_bundle_id_drift_count", namespace="temporal", pod="infra-worker-new"}',
          value: 3,
        },
      ],
    },
  );
});

test("uninitialized restarts and empty-certificate audits do not trigger false alerts", async () => {
  await expectEvaluated(
    [
      {
        minDays: 0,
        expiringSoonCount: 0,
        g1Count: 0,
        invalidProfiles: 0,
        bundleIdDrift: 0,
        timestamp: 0,
      },
    ],
    {
      [APPLE_CERTIFICATE_EXPIRING_SOON_EXPR]: [],
      [APPLE_DEVELOPER_ID_G1_CERT_PRESENT_EXPR]: [],
      [APPLE_PROVISIONING_PROFILE_INVALID_EXPR]: [],
      [APPLE_ASC_BUNDLE_ID_DRIFT_EXPR]: [],
    },
  );

  await expectEvaluated(
    [
      {
        minDays: 0,
        expiringSoonCount: 0,
        g1Count: 0,
        invalidProfiles: 0,
        bundleIdDrift: 0,
        timestamp: 200,
      },
    ],
    {
      [APPLE_CERTIFICATE_EXPIRING_SOON_EXPR]: [],
    },
  );
});

test("the stale alert fires when observations are older than 36h or absent", async () => {
  await expectEvaluated([{ timestamp: -140_000 }], {
    [APPLE_ASC_AUDIT_STALE_EXPR]: [{ labels: "{}", value: 140_300 }],
  });

  await expectEvaluated([], {
    [APPLE_ASC_AUDIT_STALE_EXPR]: [{ labels: "{}", value: 1 }],
  });
});
