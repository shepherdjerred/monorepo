import { describe, expect, it } from "vitest";
import { makePinterestTestFetch } from "@shepherdjerred/ops-clients/test-support/pinterest-fetch.ts";
import {
  buildPinterestAuthorizeUrl,
  exchangePinterestAuthorizationCode,
  exchangePinterestToken,
  redactPinterestSecrets,
} from "./auth.ts";

describe("pinterest auth", () => {
  it("builds an OAuth authorize URL with requested scopes and state", () => {
    const url = new URL(
      buildPinterestAuthorizeUrl({
        clientId: "12345",
        redirectUri: "http://127.0.0.1:8787/callback",
        state: "csrf-abc",
      }),
    );
    expect(url.origin + url.pathname).toBe("https://www.pinterest.com/oauth/");
    expect(url.searchParams.get("client_id")).toBe("12345");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "http://127.0.0.1:8787/callback",
    );
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("state")).toBe("csrf-abc");
    expect(url.searchParams.get("scope")).toContain("ads:read");
    expect(url.searchParams.get("scope")).toContain("ads:write");
    expect(url.searchParams.get("scope")).toContain("pins:write");
  });

  it("exchanges refresh_token with Basic Auth and returns parsed token", async () => {
    const { fetchImpl, calls } = makePinterestTestFetch([
      () =>
        Response.json({
          access_token: "pina_access_123",
          token_type: "bearer",
          expires_in: 3600,
          scope: "ads:read ads:write",
          refresh_token: "pina_refresh_new",
        }),
    ]);

    const now = new Date("2026-12-20T00:00:00Z");
    const token = await exchangePinterestToken(
      {
        mode: "refresh_token",
        clientId: "app-id",
        clientSecret: "super-secret",
        refreshToken: "old-refresh",
      },
      { fetchImpl, now },
    );

    expect(token.accessToken).toBe("pina_access_123");
    expect(token.refreshToken).toBe("pina_refresh_new");
    expect(token.expiresAt.toISOString()).toBe("2026-12-20T01:00:00.000Z");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.pinterest.com/v5/oauth/token");
    expect(calls[0]?.body).toBe(
      "grant_type=refresh_token&refresh_token=old-refresh",
    );
  });

  it("exchanges client_credentials for ads:read fallback", async () => {
    const { fetchImpl, calls } = makePinterestTestFetch([
      () =>
        Response.json({
          access_token: "pina_cc_token",
          token_type: "bearer",
          expires_in: 7200,
        }),
    ]);

    const token = await exchangePinterestToken(
      {
        mode: "client_credentials",
        clientId: "app-id",
        clientSecret: "secret-val",
      },
      { fetchImpl },
    );
    expect(token.accessToken).toBe("pina_cc_token");
    expect(calls[0]?.body).toBe(
      "grant_type=client_credentials&scope=ads%3Aread",
    );
  });

  it("exchanges authorization code with continuous_refresh=true", async () => {
    const { fetchImpl, calls } = makePinterestTestFetch([
      () =>
        Response.json({
          access_token: "pina_new_access",
          refresh_token: "pina_new_refresh",
          expires_in: 2_592_000,
        }),
    ]);
    const token = await exchangePinterestAuthorizationCode({
      clientId: "app-id",
      clientSecret: "secret-val",
      code: "auth-code-99",
      redirectUri: "http://127.0.0.1:8787/callback",
      fetchImpl,
    });
    expect(token.refreshToken).toBe("pina_new_refresh");
    expect(calls[0]?.body).toContain("grant_type=authorization_code");
    expect(calls[0]?.body).toContain("continuous_refresh=true");
  });

  it("redacts secrets, tokens, and auth headers on token errors", async () => {
    const { fetchImpl } = makePinterestTestFetch([
      () =>
        Response.json(
          {
            message:
              "invalid client_secret super-secret and pina_secretToken123 Bearer tok_abc Basic dXNlcjpwYXNz",
            refresh_token: "ref-999",
          },
          { status: 401 },
        ),
    ]);

    await expect(
      exchangePinterestToken(
        {
          mode: "refresh_token",
          clientId: "app-id",
          clientSecret: "super-secret",
          refreshToken: "ref-999",
        },
        { fetchImpl },
      ),
    ).rejects.toThrow(/HTTP 401/);

    const redacted = redactPinterestSecrets(
      "secret=super-secret pina_abc123 Bearer xyz Basic YWJj",
      ["super-secret"],
    );
    expect(redacted).not.toContain("super-secret");
    expect(redacted).not.toContain("pina_abc123");
    expect(redacted).not.toContain("Bearer xyz");
    expect(redacted).not.toContain("Basic YWJj");
  });
});
