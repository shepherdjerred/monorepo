import { afterEach, describe, expect, test } from "vitest";
import { TRPCError } from "@trpc/server";
import { DiscordAccountIdSchema } from "@scout-for-lol/domain/identity/discord.ts";
import { resetConfigurationForTests } from "#src/configuration.ts";
import type { Context, WebSession } from "#src/trpc/context.ts";
import {
  assertWebCsrf,
  readWebCsrfContext,
  statusForTrpcError,
} from "#src/http/web-auth.ts";

const originalWebAppOrigin = Bun.env["WEB_APP_ORIGIN"];
const discordId = DiscordAccountIdSchema.parse("160509172704739328");

function makeSession(overrides: Partial<WebSession> = {}): WebSession {
  return {
    discordId,
    csrfToken: "csrf-token-1",
    csrfHeader: "csrf-token-1",
    origin: "https://scout-for-lol.com",
    ipAddress: null,
    userAgent: null,
    ...overrides,
  };
}

function makeUser(): NonNullable<Context["user"]> {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    discordId,
    discordUsername: "tester",
    discordAvatar: null,
    discordAccessToken: null,
    discordRefreshToken: null,
    tokenExpiresAt: null,
    analyticsUserId: "00000000-0000-4000-8000-000000000001",
    createdAt: now,
    updatedAt: now,
    lastSeenAt: null,
  };
}

function makeContext(overrides: Partial<Context> = {}): Context {
  return {
    user: makeUser(),
    webSession: makeSession(),
    clientIp: null,
    requestId: "req-1",
    ...overrides,
  };
}

afterEach(() => {
  if (originalWebAppOrigin === undefined) {
    delete Bun.env["WEB_APP_ORIGIN"];
  } else {
    Bun.env["WEB_APP_ORIGIN"] = originalWebAppOrigin;
  }
  resetConfigurationForTests();
});

describe("readWebCsrfContext", () => {
  test("returns user and webSession when both are present", () => {
    const ctx = makeContext();
    const result = readWebCsrfContext(ctx);
    expect(result.user.discordId).toBe(discordId);
    expect(result.webSession.csrfToken).toBe("csrf-token-1");
  });

  test("throws UNAUTHORIZED with default message when session is missing", () => {
    expect(() => readWebCsrfContext(makeContext({ webSession: null }))).toThrow(
      new TRPCError({
        code: "UNAUTHORIZED",
        message: "Web session required — sign in at /app/login",
      }),
    );
  });

  test("throws UNAUTHORIZED with custom message when user is missing", () => {
    expect(() =>
      readWebCsrfContext(
        makeContext({ user: null }),
        "Sign in to use explore.",
      ),
    ).toThrow(
      new TRPCError({
        code: "UNAUTHORIZED",
        message: "Sign in to use explore.",
      }),
    );
  });
});

describe("assertWebCsrf", () => {
  test("accepts matching CSRF token, header, and configured origin", () => {
    Bun.env["WEB_APP_ORIGIN"] = "https://scout-for-lol.com";
    resetConfigurationForTests();
    expect(() => {
      assertWebCsrf(makeSession());
    }).not.toThrow();
  });

  test.each([
    ["missing cookie token", { csrfToken: null }],
    ["missing header token", { csrfHeader: null }],
    ["empty tokens", { csrfToken: "", csrfHeader: "" }],
    ["mismatched tokens", { csrfToken: "abc", csrfHeader: "xyz" }],
  ])("rejects %s with FORBIDDEN", (_label, overrides) => {
    Bun.env["WEB_APP_ORIGIN"] = "https://scout-for-lol.com";
    resetConfigurationForTests();
    expect(() => {
      assertWebCsrf(makeSession(overrides));
    }).toThrow(
      new TRPCError({
        code: "FORBIDDEN",
        message: "CSRF token missing or mismatched",
      }),
    );
  });

  test("rejects mismatched origin when WEB_APP_ORIGIN is configured", () => {
    Bun.env["WEB_APP_ORIGIN"] = "https://scout-for-lol.com";
    resetConfigurationForTests();
    expect(() => {
      assertWebCsrf(makeSession({ origin: "https://evil.example" }));
    }).toThrow(
      new TRPCError({
        code: "FORBIDDEN",
        message: "Cross-origin request rejected",
      }),
    );
  });
});

describe("statusForTrpcError", () => {
  test.each([
    ["UNAUTHORIZED", 401],
    ["FORBIDDEN", 403],
    ["NOT_FOUND", 404],
    ["BAD_REQUEST", 400],
    ["TOO_MANY_REQUESTS", 429],
    ["SERVICE_UNAVAILABLE", 503],
    ["INTERNAL_SERVER_ERROR", 500],
    ["CONFLICT", 500],
  ] as const)("maps %s to HTTP %i", (code, expectedStatus) => {
    expect(statusForTrpcError(new TRPCError({ code }))).toBe(expectedStatus);
  });
});
