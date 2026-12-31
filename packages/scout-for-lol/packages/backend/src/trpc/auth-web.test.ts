import { afterAll, describe, expect, test, vi } from "vitest";
import { type ScoutUserId, ScoutUserIdSchema } from "@scout-for-lol/data";
import { withDiscordIdentity } from "#src/database/identity/account.ts";
import { linkedTestUser } from "#src/testing/test-user.ts";
import { resetConfigurationForTests } from "#src/configuration.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import { testAccountId, testScoutUserId } from "#src/testing/test-ids.ts";

/**
 * The bot-install endpoint must be gated by the same session cookie the
 * rest of the web app uses. An unauthenticated install would bounce a
 * user through Discord only to land on /app/login with the `guild_id`
 * deep-link silently dropped (the /app/installed landing route is gated
 * by RequireSession). So a missing/invalid session must short-circuit to
 * the login page instead, and only a valid session may proceed to
 * Discord's bot-authorize screen.
 */

/**
 * `handleDiscordInstall` (auth-web.ts) and `signSession`/`verifySession`
 * (jwt.ts) read `configuration.{applicationId, webAppOrigin,
 * jwtSigningSecret, discordClientSecret}` lazily at call time. The real
 * configuration module reads these from the environment behind memoized
 * getters, so we set the env and force a re-read rather than swapping in a
 * process-wide Bun module stub (which used to leak into and break sibling
 * S3 test files, since that mock was retroactive and never restored).
 *
 * `webAppOrigin` already defaults to this origin, `applicationId` is supplied
 * by the test preload, and `JWT_SIGNING_SECRET` is set by test-setup.ts — we
 * just pin the origin explicitly so the redirect assertions are stable.
 */
const TEST_APP_ORIGIN = "https://scout-for-lol.com";

Bun.env["WEB_APP_ORIGIN"] = TEST_APP_ORIGIN;
Bun.env["DISCORD_CLIENT_SECRET"] = "test-client-secret";
// The install handler now persists an attribution token, so the database
// singleton (initialized when auth-web.ts is first imported below) must point
// at a migrated test DB rather than test-setup's schemaless stub URL. Env,
// not a module stub, for the same leakage reason as the configuration note
// above; vitest isolates test files, so this cannot bleed into siblings.
const testDb = createTestDatabase("auth-web-test");
Bun.env["DATABASE_URL"] = testDb.dbUrl;
resetConfigurationForTests();

const { handleDiscordCallback, handleDiscordInstall, handleDiscordStart } =
  await import("#src/trpc/auth-web.ts");
const { SESSION_COOKIE } = await import("#src/trpc/context.ts");
const { signSession } = await import("#src/trpc/jwt.ts");
const { fetchUserGuilds } = await import("#src/lib/discord-rest.ts");

const INSTALL_URL = "https://scout.example/api/discord/install";

function installRequest(
  cookieHeader?: string,
  url: string = INSTALL_URL,
): Request {
  const headers = new Headers();
  if (cookieHeader !== undefined) {
    headers.set("Cookie", cookieHeader);
  }
  return new Request(url, { method: "GET", headers });
}

function withDevAuthMode(
  mode: "dev-login" | "oauth",
  callback: () => void,
): void {
  const originalEnvironment = Bun.env["ENVIRONMENT"];
  const originalEnableDevLogin = Bun.env["ENABLE_DEV_LOGIN"];
  const originalDevAuthMode = Bun.env["DEV_AUTH_MODE"];
  Bun.env["ENVIRONMENT"] = "dev";
  Bun.env["ENABLE_DEV_LOGIN"] = "true";
  Bun.env["DEV_AUTH_MODE"] = mode;
  resetConfigurationForTests();

  try {
    callback();
  } finally {
    if (originalEnvironment === undefined) delete Bun.env["ENVIRONMENT"];
    else Bun.env["ENVIRONMENT"] = originalEnvironment;
    if (originalEnableDevLogin === undefined)
      delete Bun.env["ENABLE_DEV_LOGIN"];
    else Bun.env["ENABLE_DEV_LOGIN"] = originalEnableDevLogin;
    if (originalDevAuthMode === undefined) delete Bun.env["DEV_AUTH_MODE"];
    else Bun.env["DEV_AUTH_MODE"] = originalDevAuthMode;
    resetConfigurationForTests();
  }
}

async function expectRecordedSurface(
  surface: "marketing_home" | "onboarding_wizard",
): Promise<void> {
  const { jwt } = await signSession({
    userId: testScoutUserId(testAccountId("4242")),
  });
  const response = await handleDiscordInstall(
    installRequest(
      `${SESSION_COOKIE}=${jwt}`,
      `${INSTALL_URL}?surface=${surface}`,
    ),
  );

  const target = new URL(response.headers.get("Location") ?? "");
  const state = target.searchParams.get("state");
  const tokenRow = await testDb.prisma.installAttributionToken.findUnique({
    where: { token: state ?? "" },
  });
  expect(tokenRow?.surface).toBe(surface);
}

describe("handleDiscordInstall", () => {
  test("redirects to /app/login when no session cookie is present", async () => {
    const response = await handleDiscordInstall(installRequest());

    expect(response.status).toBe(302);
    const location = response.headers.get("Location");
    expect(location).not.toBeNull();
    const target = new URL(location ?? "");
    // Stays on our own origin's login route — never bounces to Discord.
    expect(target.host).not.toBe("discord.com");
    expect(target.pathname).toBe("/app/login");
    // returnTo brings the user back to the guild picker after sign-in.
    expect(target.searchParams.get("returnTo")).toBe("/app/");
  });

  test("redirects to /app/login when the session cookie is invalid", async () => {
    const response = await handleDiscordInstall(
      installRequest(`${SESSION_COOKIE}=not-a-real-jwt`),
    );

    expect(response.status).toBe(302);
    const target = new URL(response.headers.get("Location") ?? "");
    expect(target.host).not.toBe("discord.com");
    expect(target.pathname).toBe("/app/login");
    expect(target.searchParams.get("returnTo")).toBe("/app/");
  });

  test("redirects to Discord bot-authorize when the session is valid", async () => {
    // The handler binds the minted attribution token to the session's account.
    const { jwt } = await signSession({
      userId: testScoutUserId(testAccountId("4242")),
    });
    const response = await handleDiscordInstall(
      installRequest(`${SESSION_COOKIE}=${jwt}`),
    );

    expect(response.status).toBe(302);
    const target = new URL(response.headers.get("Location") ?? "");
    expect(target.host).toBe("discord.com");
    expect(target.pathname).toBe("/api/oauth2/authorize");
    // The bot-install URL carries the install scopes + permission bits and
    // points the post-install redirect at the SPA's landing route.
    expect(target.searchParams.get("scope")).toBe(
      "bot applications.commands identify",
    );
    expect(target.searchParams.get("permissions")).not.toBeNull();
    expect(target.searchParams.get("redirect_uri")).toBe(
      `${TEST_APP_ORIGIN}/api/auth/discord/callback`,
    );
    // The identify scope opts into Discord's redirecting authorization-code
    // flow; bot-only authorization ends on Discord's close-this-window page.
    expect(target.searchParams.get("response_type")).toBe("code");

    // The `state` param is the single-use attribution token, persisted and
    // bound to the session user + originating surface (default guild_picker).
    const state = target.searchParams.get("state");
    expect(state).toMatch(/^[0-9a-f]{64}$/);
    const tokenRow = await testDb.prisma.installAttributionToken.findUnique({
      where: { token: state ?? "" },
    });
    expect(tokenRow).toMatchObject({
      userId: testScoutUserId(testAccountId("4242")),
      surface: "guild_picker",
      consumedAt: null,
    });
  });

  test("records the onboarding surface from the query param", async () => {
    await expectRecordedSurface("onboarding_wizard");
  });

  test("records the marketing homepage surface from the query param", async () => {
    await expectRecordedSurface("marketing_home");
  });

  test("returns advanced bot installs to the installed landing page", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json(
        {
          access_token: "temporary-access-token",
          token_type: "Bearer",
          expires_in: 604_800,
          refresh_token: "temporary-refresh-token",
          scope: "bot applications.commands identify",
        },
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    try {
      const state = "a".repeat(64);
      const response = await handleDiscordCallback(
        installRequest(
          undefined,
          `${INSTALL_URL}?code=install-code&state=${state}&guild_id=${testAccountId("4242")}`,
        ),
      );

      expect(response.status).toBe(302);
      const location = new URL(response.headers.get("Location") ?? "");
      expect(location.pathname).toBe("/app/installed");
      expect(location.searchParams.get("state")).toBe(state);
      expect(location.searchParams.get("guild_id")).toBe(testAccountId("4242"));
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

async function storedUser(id: ScoutUserId) {
  return linkedTestUser(
    await testDb.prisma.user.findUniqueOrThrow({
      where: { id },
      include: withDiscordIdentity,
    }),
  );
}

async function guildReauthFixture(
  suffix: string,
  firstGuildsResponse: Promise<Response>,
  tokenStatus = 200,
) {
  const row = await testDb.prisma.user.create({
    include: withDiscordIdentity,
    data: {
      id: testScoutUserId(testAccountId(suffix)),
      discordIdentity: { create: { discordUserId: testAccountId(suffix) } },
      discordUsername: "before-login",
      discordAccessToken: "before-login-access",
      discordRefreshToken: "before-login-refresh",
      tokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
    },
  });
  const user = linkedTestUser(row);
  const guildReads: string[] = [];
  const firstReadStarted = Promise.withResolvers<boolean>();
  const fetchMock = vi.fn(
    (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (url.endsWith("/users/@me/guilds")) {
        guildReads.push(new Headers(init?.headers).get("authorization") ?? "");
        if (guildReads.length === 1) {
          firstReadStarted.resolve(true);
          return firstGuildsResponse;
        }
        return Promise.resolve(Response.json([]));
      }
      if (url.endsWith("/oauth2/token")) {
        if (tokenStatus !== 200) {
          return Promise.resolve(
            new Response("fixture exchange rejected", { status: tokenStatus }),
          );
        }
        return Promise.resolve(
          Response.json(
            {
              access_token: "after-login-access",
              token_type: "Bearer",
              expires_in: 604_800,
              refresh_token: "after-login-refresh",
              scope: "identify guilds",
            },
            { status: tokenStatus },
          ),
        );
      }
      if (url.endsWith("/users/@me")) {
        return Promise.resolve(
          Response.json({
            id: user.discordId,
            username: "after-login",
            discriminator: "0",
            avatar: null,
          }),
        );
      }
      throw new Error(`Unexpected fixture fetch: ${url}`);
    },
  );
  vi.stubGlobal("fetch", fetchMock);
  const nonce = "guild-reauth-nonce";
  const request = installRequest(
    `scout_oauth_state=${nonce}`,
    `${TEST_APP_ORIGIN}/api/auth/discord/callback?code=fixture-code&state=${encodeURIComponent(`${nonce}|/app/`)}`,
  );
  return { user, guildReads, firstReadStarted, request };
}

const preLoginGuilds = [
  {
    id: "100000000000000286",
    name: "Old",
    icon: null,
    owner: true,
    permissions: "8",
  },
];

describe("handleDiscordCallback membership ownership", () => {
  test("successful OAuth replaces a populated pre-login guild cache", async () => {
    const fixture = await guildReauthFixture(
      "84001",
      Promise.resolve(Response.json(preLoginGuilds)),
    );
    try {
      expect(await fetchUserGuilds(fixture.user)).toEqual(preLoginGuilds);
      const response = await handleDiscordCallback(fixture.request);
      expect(response.status).toBe(302);
      const afterLogin = await storedUser(fixture.user.id);
      expect(await fetchUserGuilds(afterLogin)).toEqual([]);
      expect(fixture.guildReads).toEqual([
        "Bearer before-login-access",
        "Bearer after-login-access",
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("sign-in heals an account the previous release created, without a second one", async () => {
    const discordId = testAccountId("84004");
    const fixture = await guildReauthFixture(
      "84004",
      Promise.resolve(Response.json([])),
    );
    try {
      // The shape the previous release leaves: keyed by the Discord ID, with no
      // row in the table it does not know about.
      const legacyId = ScoutUserIdSchema.parse(discordId);
      await testDb.prisma.discordIdentity.delete({
        where: { discordUserId: discordId },
      });
      await testDb.prisma.user.update({
        where: { id: fixture.user.id },
        data: { id: legacyId },
      });

      const response = await handleDiscordCallback(fixture.request);

      expect(response.status).toBe(302);
      expect(
        await testDb.prisma.user.findMany({
          where: { id: { in: [legacyId, fixture.user.id] } },
          include: withDiscordIdentity,
        }),
      ).toMatchObject([
        {
          id: discordId,
          discordIdentity: { discordUserId: discordId },
          discordUsername: "after-login",
          discordAccessToken: "after-login-access",
        },
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("an old pending read completing after OAuth cannot repopulate membership", async () => {
    const pending = Promise.withResolvers<Response>();
    const fixture = await guildReauthFixture("84002", pending.promise);
    try {
      const oldRead = fetchUserGuilds(fixture.user);
      await fixture.firstReadStarted.promise;
      const response = await handleDiscordCallback(fixture.request);
      expect(response.status).toBe(302);
      const afterLogin = await storedUser(fixture.user.id);
      expect(await fetchUserGuilds(afterLogin)).toEqual([]);
      pending.resolve(Response.json(preLoginGuilds));
      expect(await oldRead).toEqual(preLoginGuilds);
      expect(await fetchUserGuilds(afterLogin)).toEqual([]);
      expect(fixture.guildReads).toEqual([
        "Bearer before-login-access",
        "Bearer after-login-access",
      ]);
    } finally {
      pending.resolve(Response.json(preLoginGuilds));
      vi.unstubAllGlobals();
    }
  });

  test("a failed OAuth exchange preserves pending membership ownership", async () => {
    const pending = Promise.withResolvers<Response>();
    const fixture = await guildReauthFixture("84003", pending.promise, 400);
    try {
      const oldRead = fetchUserGuilds(fixture.user);
      await fixture.firstReadStarted.promise;
      const response = await handleDiscordCallback(fixture.request);
      expect(response.status).toBe(400);
      const stillPending = fetchUserGuilds(fixture.user);
      pending.resolve(Response.json(preLoginGuilds));
      expect(await Promise.all([oldRead, stillPending])).toEqual([
        preLoginGuilds,
        preLoginGuilds,
      ]);
      expect(fixture.guildReads).toEqual(["Bearer before-login-access"]);
      expect(
        await testDb.prisma.user.findUniqueOrThrow({
          where: { id: fixture.user.id },
        }),
      ).toMatchObject({ discordAccessToken: "before-login-access" });
    } finally {
      pending.resolve(Response.json(preLoginGuilds));
      vi.unstubAllGlobals();
    }
  });
});

describe("handleDiscordStart", () => {
  test("uses the local signed session when dev-login mode is enabled", () => {
    withDevAuthMode("dev-login", () => {
      const response = handleDiscordStart(
        new Request(
          `${TEST_APP_ORIGIN}/api/auth/discord/start?returnTo=/app/players`,
        ),
      );

      expect(response.status).toBe(302);
      const target = new URL(response.headers.get("Location") ?? "");
      expect(target.origin).toBe(TEST_APP_ORIGIN);
      expect(target.pathname).toBe("/api/dev/login");
      expect(target.searchParams.get("returnTo")).toBe("/app/players");
    });
  });

  test("rejects an external return path in local dev-login mode", () => {
    withDevAuthMode("dev-login", () => {
      const response = handleDiscordStart(
        new Request(
          `${TEST_APP_ORIGIN}/api/auth/discord/start?returnTo=https%3A%2F%2Fevil.example%2F`,
        ),
      );

      expect(response.status).toBe(302);
      const target = new URL(response.headers.get("Location") ?? "");
      expect(target.pathname).toBe("/api/dev/login");
      expect(target.searchParams.get("returnTo")).toBe("/app/");
    });
  });

  test("keeps the Discord OAuth flow when local OAuth is selected", () => {
    withDevAuthMode("oauth", () => {
      const response = handleDiscordStart(
        new Request(`${TEST_APP_ORIGIN}/api/auth/discord/start`),
      );

      expect(response.status).toBe(302);
      const target = new URL(response.headers.get("Location") ?? "");
      expect(target.host).toBe("discord.com");
      expect(target.searchParams.get("redirect_uri")).toBe(
        `${TEST_APP_ORIGIN}/api/auth/discord/callback`,
      );
    });
  });
});

afterAll(async () => {
  await testDb.prisma.$disconnect();
});
