import { describe, expect, test } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  exchangeAnthropicFederationAdminToken,
  resolveLocalAnthropicFederationAuthToken,
  type FetchLike,
} from "./anthropic-federation-auth.ts";

const envValues: Readonly<Record<string, string>> = {
  ANTHROPIC_ADMIN_ORGANIZATION_ID: "org_fixture_123",
  ANTHROPIC_ADMIN_FEDERATION_RULE_ID: "fedrule_fixture_456",
  ANTHROPIC_ADMIN_SERVICE_ACCOUNT_ID: "svcacct_fixture_789",
};

const readEnv = (name: string): string => {
  const value = envValues[name];
  if (value === undefined) throw new Error(`Missing env: ${name}`);
  return value;
};

describe("exchangeAnthropicFederationAdminToken", () => {
  test("exchanges the projected JWT via RFC 7523 for an org:admin access token without workspace_id", async () => {
    const requests: { url: string; method?: string; body: unknown }[] = [];
    const fakeFetch: FetchLike = async (input, init) => {
      requests.push({
        url: input,
        ...(init?.method === undefined ? {} : { method: init.method }),
        body: JSON.parse(typeof init?.body === "string" ? init.body : "{}"),
      });
      return Response.json(
        {
          access_token: "sk-ant-oat-fixture-admin-token",
          expires_in: 600,
          token_type: "Bearer",
        },
        { status: 200 },
      );
    };

    const dir = await mkdtemp(path.join(tmpdir(), "anthropic-fed-auth-"));
    try {
      const tokenPath = path.join(dir, "token");
      await writeFile(
        tokenPath,
        "fixture-jwt-header.fixture-payload.sig\n",
        "utf8",
      );

      const result = await exchangeAnthropicFederationAdminToken({
        config: { identityTokenFile: tokenPath },
        deps: { fetch: fakeFetch, readEnv },
      });

      expect(result).toEqual({
        accessToken: "sk-ant-oat-fixture-admin-token",
        expiresInSeconds: 600,
      });
      expect(requests).toEqual([
        {
          url: "https://api.anthropic.com/v1/oauth/token",
          method: "POST",
          body: {
            grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
            assertion: "fixture-jwt-header.fixture-payload.sig",
            federation_rule_id: "fedrule_fixture_456",
            organization_id: "org_fixture_123",
            service_account_id: "svcacct_fixture_789",
          },
        },
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("rejects an empty projected JWT file before making any HTTP call", async () => {
    let called = false;
    await expect(
      exchangeAnthropicFederationAdminToken({
        config: { identityTokenFile: "/var/run/secrets/empty/token" },
        deps: {
          fetch: async () => {
            called = true;
            return new Response();
          },
          readIdentityToken: async () => "   \n",
          readEnv,
        },
      }),
    ).rejects.toThrow("is empty");
    expect(called).toBe(false);
  });

  test("withholds raw provider body on HTTP errors and malformed responses", async () => {
    const secretFragment = "sensitive-provider-diagnostic-value";
    const failingFetch: FetchLike = async () =>
      new Response(`error: ${secretFragment}`, { status: 401 });

    await expect(
      exchangeAnthropicFederationAdminToken({
        deps: {
          fetch: failingFetch,
          readIdentityToken: async () => "fixture-jwt",
          readEnv,
        },
      }),
    ).rejects.toThrow("HTTP 401");

    try {
      await exchangeAnthropicFederationAdminToken({
        deps: {
          fetch: failingFetch,
          readIdentityToken: async () => "fixture-jwt",
          readEnv,
        },
      });
    } catch (error) {
      expect(String(error)).not.toContain(secretFragment);
    }

    await expect(
      exchangeAnthropicFederationAdminToken({
        deps: {
          fetch: async () => new Response("not-json", { status: 200 }),
          readIdentityToken: async () => "fixture-jwt",
          readEnv,
        },
      }),
    ).rejects.toThrow("invalid JSON");

    await expect(
      exchangeAnthropicFederationAdminToken({
        deps: {
          fetch: async () =>
            Response.json({ access_token: "" }, { status: 200 }),
          readIdentityToken: async () => "fixture-jwt",
          readEnv,
        },
      }),
    ).rejects.toThrow("unexpected body");
  });
});

describe("resolveLocalAnthropicFederationAuthToken", () => {
  test("prefers explicit ANTHROPIC_AUTH_TOKEN when provided", async () => {
    const token = await resolveLocalAnthropicFederationAuthToken({
      readOptionalEnv: (name) =>
        name === "ANTHROPIC_AUTH_TOKEN" ? "  explicit-local-token  " : null,
      fileExists: async () => false,
    });
    expect(token).toBe("explicit-local-token");
  });

  test("exchanges the projected identity token when explicit token is absent and file exists", async () => {
    const token = await resolveLocalAnthropicFederationAuthToken({
      readOptionalEnv: (name) =>
        name === "ANTHROPIC_ADMIN_IDENTITY_TOKEN_FILE"
          ? "/custom/admin/token"
          : null,
      fileExists: async (candidate) => candidate === "/custom/admin/token",
      deps: {
        readEnv,
        readIdentityToken: async () => "fixture-jwt",
        fetch: async () =>
          Response.json(
            {
              access_token: "minted-admin-token",
              expires_in: 600,
            },
            { status: 200 },
          ),
      },
    });
    expect(token).toBe("minted-admin-token");
  });

  test("fails cleanly when neither ANTHROPIC_AUTH_TOKEN nor projected token file is present", async () => {
    await expect(
      resolveLocalAnthropicFederationAuthToken({
        readOptionalEnv: () => null,
        fileExists: async () => false,
      }),
    ).rejects.toThrow(
      "anthropic-federation requires ANTHROPIC_AUTH_TOKEN or a projected admin identity token at /var/run/secrets/anthropic-federation-admin/token",
    );
  });
});
