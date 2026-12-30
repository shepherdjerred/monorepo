import { expect, test } from "vitest";
import anthropicDesired from "#tofu/anthropic/desired-state.json" with { type: "json" };
import anthropicFederationDesired from "#tofu/anthropic-federation/desired-state.json" with { type: "json" };
import {
  extractConfiguredAnthropicCaps,
  parseManualVerificationArgs,
  probeAnthropicSpendLimits,
} from "./anthropic-spend-limit-probe.ts";
import type { FetchLike } from "./anthropic-federation-auth.ts";

const unavailableSpendLimitFetch: FetchLike = async (url) => {
  if (url.includes("/workspaces")) {
    return Response.json(
      {
        data: [
          { id: "wrkspc_beta", name: "beta" },
          { id: "wrkspc_prod", name: "prod" },
        ],
        has_more: false,
      },
      { status: 200 },
    );
  }
  return Response.json(
    { error: { type: "permission_error" } },
    { status: 403 },
  );
};

test("extracts configured caps from committed anthropic and anthropic-federation desired states", () => {
  const caps = extractConfiguredAnthropicCaps({
    anthropic: anthropicDesired,
    anthropicFederation: anthropicFederationDesired,
  });
  expect(caps).toEqual([
    {
      stack: "anthropic",
      key: "monthly",
      scope: "organization",
      workspaceName: null,
      workspaceId: null,
      period: "monthly",
      desiredAmountCents: "25000",
      tofuManaged: false,
    },
  ]);
});

const syntheticAnthropicDesired = {
  ...anthropicDesired,
  anthropic_manage_spend_limits: true,
  anthropic_workspaces: {
    hermes: { name: "hermes" },
    "developer-desktop": { name: "developer-desktop" },
    "llm-gateway": { name: "llm-gateway" },
  },
  anthropic_organization_spend_limits: {
    monthly: { period: "monthly", amount: "25000" },
  },
  anthropic_workspace_spend_limits: {
    "hermes-monthly": {
      workspace_key: "hermes",
      period: "monthly",
      amount: "5000",
    },
    "developer-desktop-monthly": {
      workspace_key: "developer-desktop",
      period: "monthly",
      amount: "1000",
    },
  },
};

const syntheticFederationDesired = {
  ...anthropicFederationDesired,
  anthropic_federation_manage_workspace_spend_limits: false,
  anthropic_federation_workspaces: {
    beta: { name: "beta", monthly_spend_limit_cents: "1000" },
    prod: { name: "prod", monthly_spend_limit_cents: "1000" },
  },
};

test("classifies caps as api-managed, manually-verified, or unverified when the spend-limit API is available", async () => {
  const methods: string[] = [];
  const caps = extractConfiguredAnthropicCaps({
    anthropic: syntheticAnthropicDesired,
    anthropicFederation: syntheticFederationDesired,
  });
  const fakeFetch: FetchLike = async (url, init) => {
    methods.push(init?.method ?? "GET");
    if (url.includes("/workspaces")) {
      return Response.json(
        {
          data: [
            { id: "wrkspc_hermes", name: "hermes" },
            { id: "wrkspc_desktop", name: "developer-desktop" },
            { id: "wrkspc_beta", name: "beta" },
            { id: "wrkspc_prod", name: "prod" },
          ],
          has_more: false,
        },
        { status: 200 },
      );
    }
    if (url.includes("/spend_limits")) {
      return Response.json(
        {
          data: [
            {
              amount: "25000",
              period: "monthly",
              scope: { type: "organization" },
            },
            {
              amount: "5000",
              period: "monthly",
              scope: { type: "workspace", workspace_id: "wrkspc_hermes" },
            },
            {
              amount: "9999",
              period: "monthly",
              scope: { type: "workspace", workspace_id: "wrkspc_desktop" },
            },
            {
              amount: "1000",
              period: "monthly",
              scope: { type: "workspace", workspace_id: "wrkspc_beta" },
            },
          ],
          has_more: false,
        },
        { status: 200 },
      );
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const report = await probeAnthropicSpendLimits({
    adminApiKey: "sk-ant-admin-fixture",
    caps,
    fetch: fakeFetch,
    now: () => new Date("2026-12-16T00:00:00.000Z"),
  });

  expect(methods.every((method) => method === "GET")).toBe(true);
  expect(report.apiCapability).toBe("available");
  expect(report.apiHttpStatus).toBe(200);
  expect(report.summary).toEqual({
    total: 5,
    apiManaged: 2,
    manuallyVerified: 1,
    unverified: 2,
  });
  const byKey = new Map(
    report.caps.map((entry) => [`${entry.stack}:${entry.key}`, entry]),
  );
  expect(byKey.get("anthropic:monthly")?.status).toBe("api-managed");
  expect(byKey.get("anthropic:hermes-monthly")?.status).toBe("api-managed");
  expect(byKey.get("anthropic:developer-desktop-monthly")).toMatchObject({
    status: "unverified",
    reason: "amount-mismatch",
    observedAmountCents: "9999",
  });
  expect(byKey.get("anthropic-federation:beta")).toMatchObject({
    status: "manually-verified",
    reason: "api-matches-console-cap-tofu-flag-disabled",
    tofuManaged: false,
  });
  // The gateway workspace inherits the Anthropic organization limit.
  expect(byKey.has("anthropic:llm-gateway-monthly")).toBe(false);
  expect(byKey.get("anthropic-federation:prod")).toMatchObject({
    status: "unverified",
    reason: "limit-not-found",
  });
});

test("reports unavailable API without assuming GA, honoring explicit manual verifications", async () => {
  const caps = extractConfiguredAnthropicCaps({
    anthropicFederation: syntheticFederationDesired,
  });

  const report = await probeAnthropicSpendLimits({
    adminApiKey: "sk-ant-admin-fixture",
    caps,
    manualVerifications: parseManualVerificationArgs([
      "--manual-verified",
      "anthropic-federation:beta=1000",
      "--manual-verified",
      "anthropic-federation:prod=500",
    ]),
    fetch: unavailableSpendLimitFetch,
    now: () => new Date("2026-12-16T00:00:00.000Z"),
  });

  expect(report.apiCapability).toBe("unavailable");
  expect(report.apiHttpStatus).toBe(403);
  expect(report.summary).toEqual({
    total: 2,
    apiManaged: 0,
    manuallyVerified: 1,
    unverified: 1,
  });
  expect(report.caps[0]).toMatchObject({
    key: "beta",
    status: "manually-verified",
    reason: "spend-limit-api-unavailable-manual-verification-recorded",
  });
  expect(report.caps[1]).toMatchObject({
    key: "prod",
    status: "unverified",
    reason: "spend-limit-api-unavailable",
  });
});

test("fails with withheld provider output on auth or server errors", async () => {
  const secretFragment = "sensitive-error-body";
  const caps = extractConfiguredAnthropicCaps({
    anthropicFederation: anthropicFederationDesired,
  });
  const fakeFetch: FetchLike = async () =>
    new Response(secretFragment, { status: 500 });

  await expect(
    probeAnthropicSpendLimits({
      adminApiKey: "sk-ant-admin-fixture",
      caps,
      fetch: fakeFetch,
    }),
  ).rejects.toThrow("HTTP 500");

  try {
    await probeAnthropicSpendLimits({
      adminApiKey: "sk-ant-admin-fixture",
      caps,
      fetch: fakeFetch,
    });
  } catch (error) {
    expect(String(error)).not.toContain(secretFragment);
  }
});
