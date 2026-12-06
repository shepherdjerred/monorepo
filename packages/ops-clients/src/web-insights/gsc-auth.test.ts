import { describe, expect, test } from "vitest";
import {
  GSC_READONLY_SCOPE,
  ServiceAccountKeySchema,
  createServiceAccountJwt,
  exchangeServiceAccountToken,
  redactGscSecrets,
} from "./gsc-auth.ts";
import { generateEphemeralRsaKeyPair } from "@shepherdjerred/ops-clients/test-support/web-insights.ts";

function base64UrlToUint8Array(value: string): Uint8Array<ArrayBuffer> {
  const padded = value
    .replaceAll("-", "+")
    .replaceAll("_", "/")
    .padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(padded);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.codePointAt(i) ?? 0;
  }
  return bytes;
}

describe("GSC service account auth", () => {
  test("signs a valid RS256 JWT with readonly scope verifiable by public key", async () => {
    const { privateKeyPem, publicKey } = await generateEphemeralRsaKeyPair();
    const key = ServiceAccountKeySchema.parse({
      client_email: "gsc-reader@example-project.iam.gserviceaccount.com",
      private_key: privateKeyPem,
    });
    const fixedNow = new Date("2026-04-01T12:00:00.000Z");

    const jwt = await createServiceAccountJwt(key, fixedNow);
    const parts = jwt.split(".");
    expect(parts).toHaveLength(3);

    const [encodedHeader, encodedPayload, encodedSig] = parts;
    if (
      encodedHeader === undefined ||
      encodedPayload === undefined ||
      encodedSig === undefined
    ) {
      throw new Error("Expected 3 JWT segments");
    }

    const header: unknown = JSON.parse(
      new TextDecoder().decode(base64UrlToUint8Array(encodedHeader)),
    );
    const payload: unknown = JSON.parse(
      new TextDecoder().decode(base64UrlToUint8Array(encodedPayload)),
    );

    expect(header).toEqual({ alg: "RS256", typ: "JWT" });
    expect(payload).toEqual({
      iss: "gsc-reader@example-project.iam.gserviceaccount.com",
      scope: GSC_READONLY_SCOPE,
      aud: "https://oauth2.googleapis.com/token",
      iat: 1_775_044_800,
      exp: 1_775_048_400,
    });

    const verified = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      publicKey,
      base64UrlToUint8Array(encodedSig),
      new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`),
    );
    expect(verified).toBe(true);
  });

  test("exchanges JWT assertion for access token from JSON string with escaped newlines", async () => {
    const { privateKeyPem } = await generateEphemeralRsaKeyPair();
    const keyJson = JSON.stringify({
      client_email: "gsc-reader@example-project.iam.gserviceaccount.com",
      private_key: privateKeyPem.replaceAll("\n", String.raw`\n`),
      token_uri: "https://oauth2.example.test/token",
    });

    let receivedUrl = "";
    let receivedGrantType = "";
    let receivedAssertion = "";

    const mockFetch: typeof fetch = Object.assign(
      async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        receivedUrl =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        const rawBody = typeof init?.body === "string" ? init.body : "";
        const params = new URLSearchParams(rawBody);
        receivedGrantType = params.get("grant_type") ?? "";
        receivedAssertion = params.get("assertion") ?? "";
        return Response.json({
          access_token: "ya29.test-access-token-value",
          expires_in: 1800,
          token_type: "Bearer",
        });
      },
      { preconnect: globalThis.fetch.preconnect },
    );

    const fixedNow = new Date("2026-04-01T12:00:00.000Z");
    const token = await exchangeServiceAccountToken(keyJson, {
      fetchImpl: mockFetch,
      now: fixedNow,
    });

    expect(receivedUrl).toBe("https://oauth2.example.test/token");
    expect(receivedGrantType).toBe(
      "urn:ietf:params:oauth:grant-type:jwt-bearer",
    );
    expect(receivedAssertion.split(".")).toHaveLength(3);
    expect(token.accessToken).toBe("ya29.test-access-token-value");
    expect(token.tokenType).toBe("Bearer");
    expect(token.expiresAt.toISOString()).toBe("2026-04-01T12:30:00.000Z");
  });

  test("redacts private keys, JWT assertions, and access tokens from thrown errors", async () => {
    const { privateKeyPem } = await generateEphemeralRsaKeyPair();
    const leakedToken = "ya29.super-secret-access-token-999";

    const mockFetch: typeof fetch = Object.assign(
      async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const rawBody = typeof init?.body === "string" ? init.body : "";
        const params = new URLSearchParams(rawBody);
        const assertion = params.get("assertion") ?? "";
        return new Response(
          `invalid_grant: rejected ${assertion} with ${privateKeyPem} and ${leakedToken}`,
          { status: 400 },
        );
      },
      { preconnect: globalThis.fetch.preconnect },
    );

    const key = ServiceAccountKeySchema.parse({
      client_email: "gsc-reader@example-project.iam.gserviceaccount.com",
      private_key: privateKeyPem,
    });

    let caughtMessage = "";
    try {
      await exchangeServiceAccountToken(key, { fetchImpl: mockFetch });
    } catch (error) {
      caughtMessage = error instanceof Error ? error.message : String(error);
    }

    expect(caughtMessage).toContain("HTTP 400");
    expect(caughtMessage).not.toContain("BEGIN PRIVATE KEY");
    expect(caughtMessage).not.toContain(leakedToken);
    expect(caughtMessage).not.toContain("eyJ");
  });

  test("rejects malformed JSON and invalid key formats without leaking input", async () => {
    await expect(
      exchangeServiceAccountToken("{not valid json PRIVATE_SECRET"),
    ).rejects.toThrow("failed to parse JSON payload");

    await expect(
      exchangeServiceAccountToken(
        JSON.stringify({
          client_email: "not-an-email",
          private_key: "secret-key-body",
        }),
      ),
    ).rejects.toThrow("invalid fields: client_email");

    const pkcs1Header = ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" ");
    const pkcs1Footer = ["-----END", "RSA PRIVATE KEY-----"].join(" ");
    const pkcs1Key = ServiceAccountKeySchema.parse({
      client_email: "reader@example.com",
      private_key: `${pkcs1Header}\nAAAA\n${pkcs1Footer}`,
    });
    await expect(createServiceAccountJwt(pkcs1Key)).rejects.toThrow(
      "PKCS#8 PEM format",
    );
  });

  test("redactGscSecrets strips bearer headers and JSON access_token fields", () => {
    const raw =
      'Authorization: Bearer secret-bearer-123 {"access_token":"tok_abc"}';
    const redacted = redactGscSecrets(raw);
    expect(redacted).not.toContain("secret-bearer-123");
    expect(redacted).not.toContain("tok_abc");
    expect(redacted).toContain("Bearer [REDACTED]");
    expect(redacted).toContain('"access_token":"[REDACTED]"');
  });
});
