import { createVerify, generateKeyPairSync } from "node:crypto";
import { Registry } from "prom-client";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import type { AlertmanagerAlert } from "#lib/alertmanager.ts";
import {
  ASC_API_BASE_URL,
  ASC_JWT_TTL_SECONDS,
  createAscJwt,
  type AscFetch,
} from "#lib/apple-asc-client.ts";
import { createAppleAscMetrics } from "#observability/apple/metrics-apple-asc.ts";
import { APPLE_ASC_DRIFT_ALERT_TTL_MS } from "#shared/alerts/apple-asc-drift-alert.ts";
import {
  auditBundleIds,
  auditCertificates,
  auditProfiles,
  runAppleAscAuditActivity,
} from "./apple-asc-audit.ts";

const TEST_KEYPAIR = generateKeyPairSync("ec", {
  namedCurve: "prime256v1",
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

const FIXED_NOW = new Date("2026-12-16T14:00:00.000Z");

const MINI_REGISTRY = {
  bundleIds: [
    {
      key: "facet_ios",
      package: "packages/tasks-for-obsidian",
      target: "TasksForObsidian",
      identifier: "org.reactjs.native.example.TasksForObsidian",
      name: "TasksForObsidian",
      platform: "UNIVERSAL" as const,
      capabilities: [{ type: "APP_GROUPS" }],
      appGroups: ["group.com.tasksforobsidian"],
      icloudContainers: [],
      portalCapabilities: [],
    },
    {
      key: "hkctl",
      package: "packages/hkctl",
      target: "hkctl",
      identifier: "red.sjer.hkctl",
      name: "hkctl",
      platform: "UNIVERSAL" as const,
      capabilities: [{ type: "HOMEKIT" }],
      appGroups: [],
      icloudContainers: [],
      portalCapabilities: [],
    },
  ],
};

const JsonObjectSchema = z.record(z.string(), z.unknown());

function requestUrl(input: string | URL | Request): string {
  if (typeof input === "string") {
    return input;
  }
  return input instanceof URL ? input.href : input.url;
}

async function gaugeValue(
  registry: Registry,
  name: string,
): Promise<number | undefined> {
  const metric = await registry.getSingleMetric(name)?.get();
  return metric?.values[0]?.value;
}

function createPaginatedDriftFetch(
  requestedUrls: string[],
  seenAuthHeaders: string[],
): AscFetch {
  return (input, init) => {
    const url = requestUrl(input);
    requestedUrls.push(url);
    const auth = new Headers(init?.headers).get("authorization");
    if (auth !== null) {
      seenAuthHeaders.push(auth);
    }

    if (url === `${ASC_API_BASE_URL}/certificates?limit=200`) {
      return Promise.resolve(
        Response.json({
          data: [
            {
              id: "cert-1",
              type: "certificates",
              attributes: {
                displayName: "Apple Distribution",
                certificateType: "DISTRIBUTION",
                expirationDate: "2027-01-01T14:00:00.000Z", // +16d
                activated: true,
              },
            },
          ],
          links: {
            next: `${ASC_API_BASE_URL}/certificates?limit=200&cursor=page2`,
          },
        }),
      );
    }
    if (url === `${ASC_API_BASE_URL}/certificates?limit=200&cursor=page2`) {
      return Promise.resolve(
        Response.json({
          data: [
            {
              id: "cert-g1",
              type: "certificates",
              attributes: {
                displayName: "Developer ID Application",
                certificateType: "DEVELOPER_ID_APPLICATION",
                expirationDate: "2027-02-01T00:00:00.000Z",
                activated: true,
              },
            },
          ],
          links: {},
        }),
      );
    }
    if (url === `${ASC_API_BASE_URL}/profiles?limit=200`) {
      return Promise.resolve(
        Response.json({
          data: [
            {
              id: "prof-1",
              type: "profiles",
              attributes: {
                name: "Broken Profile",
                profileState: "INVALID",
                profileType: "IOS_APP_STORE",
                expirationDate: "2027-05-01T00:00:00.000Z",
              },
            },
          ],
          links: {},
        }),
      );
    }
    if (
      url ===
      `${ASC_API_BASE_URL}/bundleIds?limit=200&include=bundleIdCapabilities`
    ) {
      return Promise.resolve(
        Response.json({
          data: [
            {
              id: "bid-1",
              type: "bundleIds",
              attributes: {
                identifier: "org.reactjs.native.example.TasksForObsidian",
              },
              relationships: {
                bundleIdCapabilities: {
                  data: [{ id: "cap-1", type: "bundleIdCapabilities" }],
                },
              },
            },
          ],
          included: [
            {
              id: "cap-1",
              type: "bundleIdCapabilities",
              attributes: { capabilityType: "APP_GROUPS" },
            },
          ],
          links: {
            next: `${ASC_API_BASE_URL}/bundleIds?limit=200&include=bundleIdCapabilities&cursor=p2`,
          },
        }),
      );
    }
    if (
      url ===
      `${ASC_API_BASE_URL}/bundleIds?limit=200&include=bundleIdCapabilities&cursor=p2`
    ) {
      return Promise.resolve(
        Response.json({ data: [], included: [], links: {} }),
      );
    }
    return Promise.resolve(
      Response.json({ error: `unexpected ${url}` }, { status: 404 }),
    );
  };
}

const alignedMockFetch: AscFetch = (input) => {
  const url = requestUrl(input);
  if (url.includes("/certificates")) {
    return Promise.resolve(
      Response.json({
        data: [
          {
            id: "cert-ok",
            type: "certificates",
            attributes: {
              displayName: "Developer ID G2",
              certificateType: "DEVELOPER_ID_APPLICATION_G2",
              expirationDate: "2030-01-01T00:00:00.000Z",
              activated: true,
            },
          },
        ],
        links: {},
      }),
    );
  }
  if (url.includes("/profiles")) {
    return Promise.resolve(Response.json({ data: [], links: {} }));
  }
  return Promise.resolve(
    Response.json({
      data: [
        {
          id: "bid-1",
          type: "bundleIds",
          attributes: {
            identifier: "org.reactjs.native.example.TasksForObsidian",
          },
          relationships: {
            bundleIdCapabilities: {
              data: [{ id: "cap-1", type: "bundleIdCapabilities" }],
            },
          },
        },
        {
          id: "bid-2",
          type: "bundleIds",
          attributes: { identifier: "red.sjer.hkctl" },
          relationships: {
            bundleIdCapabilities: {
              data: [{ id: "cap-2", type: "bundleIdCapabilities" }],
            },
          },
        },
      ],
      included: [
        {
          id: "cap-1",
          type: "bundleIdCapabilities",
          attributes: { capabilityType: "APP_GROUPS" },
        },
        {
          id: "cap-2",
          type: "bundleIdCapabilities",
          attributes: { capabilityType: "HOMEKIT" },
        },
      ],
      links: {},
    }),
  );
};

const crossOriginMockFetch: AscFetch = (input) => {
  const url = requestUrl(input);
  if (url.includes("/certificates")) {
    return Promise.resolve(
      Response.json({
        data: [],
        links: { next: "https://evil.example.com/steal-jwt" },
      }),
    );
  }
  return Promise.resolve(Response.json({ data: [], links: {} }));
};

describe("createAscJwt", () => {
  test("signs a valid 10-minute ES256 JWT verifiable with IEEE P1363", () => {
    const issuedAt = Math.floor(FIXED_NOW.getTime() / 1000);
    const jwt = createAscJwt({
      issuerId: "issuer-uuid-1234",
      keyId: "KEYID12345",
      privateKey: TEST_KEYPAIR.privateKey.replaceAll("\n", String.raw`\n`),
      nowSeconds: issuedAt,
    });

    const parts = jwt.split(".");
    expect(parts).toHaveLength(3);
    const [encodedHeader, encodedPayload, encodedSignature] = parts;
    if (
      encodedHeader === undefined ||
      encodedPayload === undefined ||
      encodedSignature === undefined
    ) {
      throw new Error("Expected three JWT segments");
    }

    const header = JsonObjectSchema.parse(
      JSON.parse(Buffer.from(encodedHeader, "base64url").toString("utf8")),
    );
    const payload = JsonObjectSchema.parse(
      JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8")),
    );

    expect(header).toEqual({
      alg: "ES256",
      kid: "KEYID12345",
      typ: "JWT",
    });
    expect(payload).toEqual({
      iss: "issuer-uuid-1234",
      iat: issuedAt,
      exp: issuedAt + ASC_JWT_TTL_SECONDS,
      aud: "appstoreconnect-v1",
    });

    const signature = Buffer.from(encodedSignature, "base64url");
    expect(signature.byteLength).toBe(64);
    const verifier = createVerify("SHA256");
    verifier.update(`${encodedHeader}.${encodedPayload}`);
    verifier.end();
    expect(
      verifier.verify(
        { key: TEST_KEYPAIR.publicKey, dsaEncoding: "ieee-p1363" },
        signature,
      ),
    ).toBe(true);
  });

  test("rejects a non-PEM private key", () => {
    expect(() =>
      createAscJwt({
        issuerId: "issuer-uuid-1234",
        keyId: "KEYID12345",
        privateKey: "not-a-pem-key",
      }),
    ).toThrow("ASC_PRIVATE_KEY must be a PEM private key");
  });
});

describe("auditCertificates", () => {
  test("computes min days until expiry, lists certs under 30d, and counts only legacy G1 Developer ID certs", () => {
    const summary = auditCertificates(
      [
        {
          id: "cert-soon",
          type: "certificates",
          attributes: {
            displayName: "Apple Distribution",
            certificateType: "DISTRIBUTION",
            expirationDate: "2026-12-26T14:00:00.000Z", // +10d
            activated: true,
          },
        },
        {
          id: "cert-g1",
          type: "certificates",
          attributes: {
            displayName: "Developer ID Application (G1)",
            certificateType: "DEVELOPER_ID_APPLICATION",
            expirationDate: "2027-02-01T22:12:15.000Z", // +47.34d
            activated: true,
          },
        },
        {
          id: "cert-g2",
          type: "certificates",
          attributes: {
            displayName: "Developer ID Application (G2)",
            certificateType: "DEVELOPER_ID_APPLICATION_G2",
            expirationDate: "2031-02-01T00:00:00.000Z",
            activated: true,
          },
        },
        {
          id: "cert-deactivated",
          type: "certificates",
          attributes: {
            displayName: "Revoked Cert",
            certificateType: "DEVELOPER_ID_APPLICATION",
            expirationDate: "2026-12-17T14:00:00.000Z", // +1d, must be ignored
            activated: false,
          },
        },
      ],
      FIXED_NOW,
    );

    expect(summary.totalActiveCount).toBe(3);
    expect(summary.minDaysUntilExpiry).toBeCloseTo(10, 5);
    expect(summary.expiringSoon).toEqual([
      {
        id: "cert-soon",
        name: "Apple Distribution",
        certificateType: "DISTRIBUTION",
        expirationDate: "2026-12-26T14:00:00.000Z",
        daysUntilExpiry: 10,
      },
    ]);
    expect(summary.developerIdG1CertCount).toBe(1);
    expect(summary.developerIdG1CertIds).toEqual(["cert-g1"]);
  });

  test("returns null minDaysUntilExpiry when no active certificates exist", () => {
    const summary = auditCertificates([], FIXED_NOW);
    expect(summary).toEqual({
      totalActiveCount: 0,
      minDaysUntilExpiry: null,
      expiringSoon: [],
      developerIdG1CertIds: [],
      developerIdG1CertCount: 0,
    });
  });
});

describe("auditProfiles", () => {
  test("counts INVALID profiles and profiles expiring in under 30 days", () => {
    const summary = auditProfiles(
      [
        {
          id: "prof-invalid",
          type: "profiles",
          attributes: {
            name: "Facet iOS AdHoc",
            profileState: "INVALID",
            profileType: "IOS_APP_ADHOC",
            expirationDate: "2027-06-01T00:00:00.000Z",
          },
        },
        {
          id: "prof-expiring",
          type: "profiles",
          attributes: {
            name: "Facet iOS AppStore",
            profileState: "ACTIVE",
            profileType: "IOS_APP_STORE",
            expirationDate: "2027-01-05T14:00:00.000Z", // +20d
          },
        },
        {
          id: "prof-healthy",
          type: "profiles",
          attributes: {
            name: "hkctl Mac Development",
            profileState: "ACTIVE",
            profileType: "MAC_APP_DEVELOPMENT",
            expirationDate: "2027-10-01T00:00:00.000Z",
          },
        },
      ],
      FIXED_NOW,
    );

    expect(summary.totalCount).toBe(3);
    expect(summary.invalidProfilesCount).toBe(1);
    expect(summary.invalidProfiles.map((p) => p.id)).toEqual(["prof-invalid"]);
    expect(summary.expiringSoonProfilesCount).toBe(1);
    expect(summary.expiringSoonProfiles.map((p) => p.id)).toEqual([
      "prof-expiring",
    ]);
  });
});

describe("auditBundleIds", () => {
  const testRegistry = {
    bundleIds: [
      ...MINI_REGISTRY.bundleIds,
      {
        key: "facet_macos",
        package: "packages/tasknotes-macos",
        target: "TaskNotes",
        identifier: "red.sjer.tasknotes.mac",
        name: "Facet macOS",
        platform: "UNIVERSAL" as const,
        capabilities: [],
        appGroups: [],
        icloudContainers: [],
        portalCapabilities: [],
      },
    ],
  };

  test("detects missing Bundle IDs, missing capabilities, and unexpected capability drift, ignoring Apple-implicit In-App Purchase", () => {
    const drift = auditBundleIds(
      [
        {
          id: "bid-1",
          type: "bundleIds",
          attributes: {
            identifier: "org.reactjs.native.example.TasksForObsidian",
          },
          relationships: {
            bundleIdCapabilities: {
              data: [
                { id: "cap-1", type: "bundleIdCapabilities" },
                { id: "cap-2", type: "bundleIdCapabilities" },
                { id: "cap-iap-1", type: "bundleIdCapabilities" },
              ],
            },
          },
        },
        {
          id: "bid-2",
          type: "bundleIds",
          attributes: { identifier: "red.sjer.hkctl" },
          relationships: {
            bundleIdCapabilities: {
              data: [{ id: "cap-iap-2", type: "bundleIdCapabilities" }],
            },
          },
        },
        {
          id: "bid-extra-live",
          type: "bundleIds",
          attributes: { identifier: "com.apple.legacy.ignored" },
        },
      ],
      [
        {
          id: "cap-1",
          type: "bundleIdCapabilities",
          attributes: { capabilityType: "APP_GROUPS" },
        },
        {
          id: "cap-2",
          type: "bundleIdCapabilities",
          attributes: { capabilityType: "PUSH_NOTIFICATIONS" },
        },
        {
          id: "cap-iap-1",
          type: "bundleIdCapabilities",
          attributes: { capabilityType: "IN_APP_PURCHASE" },
        },
        {
          id: "cap-iap-2",
          type: "bundleIdCapabilities",
          attributes: { capabilityType: "IN_APP_PURCHASE" },
        },
      ],
      testRegistry,
    );

    expect(drift).toEqual({
      missingBundleIds: ["red.sjer.tasknotes.mac"],
      missingCapabilities: [
        { bundleId: "red.sjer.hkctl", capability: "HOMEKIT" },
      ],
      unexpectedCapabilities: [
        {
          bundleId: "org.reactjs.native.example.TasksForObsidian",
          capability: "PUSH_NOTIFICATIONS",
        },
      ],
      totalDriftCount: 3,
    });
  });
});

describe("runAppleAscAuditActivity", () => {
  test("paginates ASC API responses, updates all Prometheus gauges, and pushes 48h drift alert", async () => {
    const requestedUrls: string[] = [];
    const seenAuthHeaders: string[] = [];
    const registry = new Registry();
    const metrics = createAppleAscMetrics(registry);
    const postedBatches: AlertmanagerAlert[][] = [];

    const report = await runAppleAscAuditActivity({
      issuerId: "issuer-123",
      keyId: "KEY123",
      privateKey: TEST_KEYPAIR.privateKey,
      alertmanagerUrl: "http://alertmanager.test:9093",
      registry: MINI_REGISTRY,
      fetchFn: createPaginatedDriftFetch(requestedUrls, seenAuthHeaders),
      metrics,
      postAlerts: (alerts) => {
        postedBatches.push(alerts);
        return Promise.resolve();
      },
      now: () => FIXED_NOW,
    });

    expect(requestedUrls).toEqual(
      expect.arrayContaining([
        `${ASC_API_BASE_URL}/certificates?limit=200`,
        `${ASC_API_BASE_URL}/certificates?limit=200&cursor=page2`,
        `${ASC_API_BASE_URL}/profiles?limit=200`,
        `${ASC_API_BASE_URL}/bundleIds?limit=200&include=bundleIdCapabilities`,
        `${ASC_API_BASE_URL}/bundleIds?limit=200&include=bundleIdCapabilities&cursor=p2`,
      ]),
    );
    expect(seenAuthHeaders.every((h) => h.startsWith("Bearer "))).toBe(true);

    expect(report.certificates.minDaysUntilExpiry).toBeCloseTo(16, 5);
    expect(report.certificates.expiringSoon).toHaveLength(1);
    expect(report.certificates.developerIdG1CertCount).toBe(1);
    expect(report.profiles.invalidProfilesCount).toBe(1);
    expect(report.bundleIdDrift.missingBundleIds).toEqual(["red.sjer.hkctl"]);
    expect(report.bundleIdDrift.totalDriftCount).toBe(1);

    expect(
      await gaugeValue(registry, "apple_certificate_min_days_until_expiry"),
    ).toBeCloseTo(16, 5);
    expect(
      await gaugeValue(registry, "apple_certificate_expiring_soon_count"),
    ).toBe(1);
    expect(await gaugeValue(registry, "apple_developer_id_g1_cert_count")).toBe(
      1,
    );
    expect(await gaugeValue(registry, "apple_invalid_profiles_count")).toBe(1);
    expect(await gaugeValue(registry, "apple_bundle_id_drift_count")).toBe(1);
    expect(
      await gaugeValue(registry, "apple_asc_audit_last_run_timestamp_seconds"),
    ).toBe(FIXED_NOW.getTime() / 1000);

    expect(postedBatches).toHaveLength(1);
    const alert = postedBatches[0]?.[0];
    expect(alert?.labels).toEqual({
      alertname: "AppleAscBundleIdDrift",
      severity: "warning",
      service: "apple-asc",
    });
    expect(alert?.startsAt).toBe(FIXED_NOW.toISOString());
    expect(alert?.endsAt).toBe(
      new Date(
        FIXED_NOW.getTime() + APPLE_ASC_DRIFT_ALERT_TTL_MS,
      ).toISOString(),
    );
    expect(alert?.annotations["description"]).toContain("red.sjer.hkctl");
  });

  test("resolves the Alertmanager drift alert immediately when live Bundle IDs align", async () => {
    const registry = new Registry();
    const metrics = createAppleAscMetrics(registry);
    const postedBatches: AlertmanagerAlert[][] = [];

    const report = await runAppleAscAuditActivity({
      issuerId: "issuer-123",
      keyId: "KEY123",
      privateKey: TEST_KEYPAIR.privateKey,
      alertmanagerUrl: "http://alertmanager.test:9093",
      registry: MINI_REGISTRY,
      fetchFn: alignedMockFetch,
      metrics,
      postAlerts: (alerts) => {
        postedBatches.push(alerts);
        return Promise.resolve();
      },
      now: () => FIXED_NOW,
    });

    expect(report.bundleIdDrift.totalDriftCount).toBe(0);
    expect(await gaugeValue(registry, "apple_bundle_id_drift_count")).toBe(0);
    expect(await gaugeValue(registry, "apple_developer_id_g1_cert_count")).toBe(
      0,
    );

    const alert = postedBatches[0]?.[0];
    expect(alert?.labels["alertname"]).toBe("AppleAscBundleIdDrift");
    expect(alert?.startsAt).toBe(FIXED_NOW.toISOString());
    expect(alert?.endsAt).toBe(FIXED_NOW.toISOString());
  });

  test("refuses cross-origin pagination links so the ASC JWT cannot be leaked", async () => {
    await expect(
      runAppleAscAuditActivity({
        issuerId: "issuer-123",
        keyId: "KEY123",
        privateKey: TEST_KEYPAIR.privateKey,
        alertmanagerUrl: "http://alertmanager.test:9093",
        registry: MINI_REGISTRY,
        fetchFn: crossOriginMockFetch,
        metrics: createAppleAscMetrics(new Registry()),
        postAlerts: () => Promise.resolve(),
        now: () => FIXED_NOW,
      }),
    ).rejects.toThrow("unexpected origin https://evil.example.com");
  });
});
