import { expect, test } from "vitest";
import { PlexPinAuthentication } from "./plex-auth.ts";
import { PlexHomeClient } from "#integrations/plex-home.ts";

function fixture() {
  const state = {
    machineId: "configured-server",
    sections: [{ key: "1", title: "Movies", type: "movie" }],
    resource: true,
    interrupt: "",
    libraryStatus: 200,
  };
  const calls: { url: URL; headers: Headers }[] = [];
  const auth = new PlexPinAuthentication(
    {
      serverMachineId: "configured-server",
      serverUrl: "http://plex.fixture",
      permittedMovieSectionId: "1",
      permittedTvSectionId: "2",
      applicationName: "Media",
      returnUrl: "http://media.fixture",
    },
    async (input, init) => {
      const url = new URL(input);
      calls.push({ url, headers: new Headers(init?.headers) });
      if (url.pathname === state.interrupt)
        throw new TypeError("private transport detail");
      if (url.pathname === "/api/v2/resources")
        return Response.json(
          state.resource
            ? [
                {
                  clientIdentifier: state.machineId,
                  provides: "server",
                  accessToken: "scoped-fixture-token",
                },
              ]
            : [],
        );
      if (url.pathname === "/api/v2/user")
        return Response.json({ id: 42, restricted: false });
      if (url.pathname === "/identity")
        return Response.json({
          MediaContainer: { machineIdentifier: state.machineId },
        });
      if (url.pathname === "/library/sections" && state.libraryStatus !== 200)
        return new Response("private provider detail", {
          status: state.libraryStatus,
        });
      if (url.pathname === "/library/sections")
        return Response.json({
          MediaContainer: {
            size: state.sections.length,
            Directory: state.sections,
          },
        });
      throw new Error("Unexpected fixture endpoint");
    },
  );
  return { state, calls, auth };
}

test.each([401, 403, 412])(
  "Plex %i refuses a new login without retrying or changing refresh behavior",
  async (status) => {
    const { auth, state, calls } = fixture();
    state.libraryStatus = status;
    await expect(
      auth.resolveServerAccess("fixture", "login"),
    ).rejects.toMatchObject({
      code: "plex_login_access_denied",
      status: 403,
      message: "Plex could not verify library access. Sign in with Plex again.",
    });
    expect(
      calls.filter(({ url }) => url.pathname === "/library/sections"),
    ).toHaveLength(1);
    await expect(auth.resolveServerAccess("fixture")).rejects.toMatchObject({
      kind: "authentication",
      status,
    });
  },
);

test("a rate-limited library read remains a rate limit during login", async () => {
  const { auth, state } = fixture();
  state.libraryStatus = 429;
  await expect(
    auth.resolveServerAccess("fixture", "login"),
  ).rejects.toMatchObject({
    code: "plex_unavailable",
    status: 429,
  });
});

test.each(["/api/v2/resources", "/identity", "/library/sections"])(
  "interrupted reads of %s are a bounded upstream failure",
  async (path) => {
    const { auth, state, calls } = fixture();
    state.interrupt = path;
    await expect(auth.resolveServerAccess("fixture")).rejects.toMatchObject({
      code: "plex_unavailable",
      message: "Plex authentication is temporarily unavailable",
      status: 502,
    });
    expect(calls.filter(({ url }) => url.pathname === path)).toHaveLength(1);
  },
);
test("authorizes exact scoped permitted libraries and never forwards account token to PMS", async () => {
  const { auth, calls } = fixture();
  await expect(
    auth.resolveServerAccess("account-fixture-token"),
  ).resolves.toMatchObject({
    accountId: "42",
    permittedSectionIds: ["1"],
    permittedMediaKinds: ["movie"],
    plexRestricted: false,
  });
  expect(
    calls
      .filter((call) => call.url.hostname === "plex.fixture")
      .every(
        (call) => call.headers.get("X-Plex-Token") === "scoped-fixture-token",
      ),
  ).toBe(true);
});
test("server membership alone cannot authorize unrelated or wrong-type libraries", async () => {
  const { auth, state } = fixture();
  state.sections = [{ key: "99", title: "Movies", type: "movie" }];
  await expect(auth.resolveServerAccess("fixture")).resolves.toBeNull();
  state.sections = [{ key: "1", title: "Music", type: "artist" }];
  await expect(auth.resolveServerAccess("fixture")).resolves.toBeNull();
  state.resource = false;
  await expect(auth.resolveServerAccess("fixture")).resolves.toBeNull();
});
test("Home users with duplicate names remain distinct and switching validates returned ID", async () => {
  let wrong = false;
  const client = new PlexHomeClient(
    "fixture-owner-token",
    async (url, init) => {
      expect(new Headers(init.headers).get("X-Plex-Token")).toBe(
        "fixture-owner-token",
      );
      if (url.pathname === "/api/home/users")
        return new Response(
          '<MediaContainer size="2"><User id="10" title="Alex" restricted="1" protected="0"/><User id="20" title="Alex" restricted="1" protected="1"/></MediaContainer>',
        );
      expect(url.pathname).toBe("/api/home/users/20/switch");
      expect(url.searchParams.get("pin")).toBe("1234");
      return new Response(
        `<user id="${wrong ? "10" : "20"}" authenticationToken="fixture-managed-token"/>`,
      );
    },
  );
  const users = await client.users();
  expect(users.map((user) => user.id)).toEqual(["10", "20"]);
  await expect(client.switchUser("20", "1234")).resolves.toBe(
    "fixture-managed-token",
  );
  wrong = true;
  await expect(client.switchUser("20", "1234")).rejects.toMatchObject({
    kind: "invalid-response",
  });
});
test("Home token issuance with a lost response is an unknown effect with no URL or PIN in the error", async () => {
  const client = new PlexHomeClient("fixture-owner-token", async () => {
    throw new Error("sensitive transport detail");
  });
  await expect(client.switchUser("20", "1234")).rejects.toMatchObject({
    kind: "outcome-unknown",
    message: "plex-home: outcome-unknown",
  });
});

test("resolveServerAccess runs resources+user and identity+sections in parallel and caches machineIdentifier for 5 minutes", async () => {
  let clock = 10_000;
  const started: string[] = [];
  const hop1Started = Promise.withResolvers<undefined>();
  const hop2Started = Promise.withResolvers<undefined>();
  const resourcesGate = Promise.withResolvers<undefined>();
  const userGate = Promise.withResolvers<undefined>();
  const identityGate = Promise.withResolvers<undefined>();
  const sectionsGate = Promise.withResolvers<undefined>();
  let gated = true;
  let identityCalls = 0;

  const auth = new PlexPinAuthentication(
    {
      serverMachineId: "configured-server",
      serverUrl: "http://plex.fixture",
      permittedMovieSectionId: "1",
      permittedTvSectionId: "2",
      applicationName: "Media",
      returnUrl: "http://media.fixture",
    },
    async (input) => {
      const url = new URL(input);
      started.push(url.pathname);
      if (started.length === 2) hop1Started.resolve(undefined);
      if (started.length === 4) hop2Started.resolve(undefined);
      if (url.pathname === "/api/v2/resources") {
        if (gated) await resourcesGate.promise;
        return Response.json([
          {
            clientIdentifier: "configured-server",
            provides: "server",
            accessToken: "scoped-token",
          },
        ]);
      }
      if (url.pathname === "/api/v2/user") {
        if (gated) await userGate.promise;
        return Response.json({ id: 42, restricted: false });
      }
      if (url.pathname === "/identity") {
        identityCalls += 1;
        if (gated) await identityGate.promise;
        return Response.json({
          MediaContainer: { machineIdentifier: "configured-server" },
        });
      }
      if (url.pathname === "/library/sections") {
        if (gated) await sectionsGate.promise;
        return Response.json({
          MediaContainer: {
            size: 1,
            Directory: [{ key: "1", title: "Movies", type: "movie" }],
          },
        });
      }
      throw new Error(`Unexpected path ${url.pathname}`);
    },
    () => clock,
  );

  const pending = auth.resolveServerAccess("account-token");
  // Hop 1: both /api/v2/resources and /api/v2/user launch concurrently before either resolves.
  await hop1Started.promise;
  expect(started).toEqual(["/api/v2/resources", "/api/v2/user"]);
  resourcesGate.resolve(undefined);
  userGate.resolve(undefined);

  // Hop 2: both /identity and /library/sections launch concurrently before either resolves.
  await hop2Started.promise;
  expect(started).toEqual([
    "/api/v2/resources",
    "/api/v2/user",
    "/identity",
    "/library/sections",
  ]);
  identityGate.resolve(undefined);
  sectionsGate.resolve(undefined);
  await expect(pending).resolves.toMatchObject({ accountId: "42" });
  expect(identityCalls).toBe(1);

  // Within 5m: /identity is served from the serverUrl cache.
  gated = false;
  clock += 5 * 60 * 1000 - 1;
  await auth.resolveServerAccess("account-token");
  expect(identityCalls).toBe(1);

  // After 5m: /identity is re-fetched.
  clock += 1;
  await auth.resolveServerAccess("account-token");
  expect(identityCalls).toBe(2);
});

function pinFixture(returnUrl: string) {
  return new PlexPinAuthentication(
    {
      serverMachineId: "configured-server",
      serverUrl: "http://plex.fixture",
      permittedMovieSectionId: "1",
      permittedTvSectionId: "2",
      applicationName: "Media",
      returnUrl,
    },
    async (input) => {
      const url = new URL(input);
      if (url.pathname === "/api/v2/pins") {
        return Response.json({
          id: 77,
          code: "PIN77",
          expiresAt: "2099-01-01T00:00:00.000Z",
        });
      }
      throw new Error(`Unexpected path ${url.pathname}`);
    },
  );
}

test("createPin appends non-secret plex_login to forwardUrl while staying bound to returnUrl origin", async () => {
  const withPath = pinFixture("https://media.fixture/callback?next=%2Flibrary");
  const created = await withPath.createPin("login-123");
  const authUrl = new URL(created.authorizationUrl);
  expect(authUrl.origin).toBe("https://app.plex.tv");
  expect(authUrl.pathname).toBe("/auth");
  const hashParams = new URLSearchParams(authUrl.hash.slice(2));
  const forwardUrl = new URL(hashParams.get("forwardUrl") ?? "");
  expect(forwardUrl.origin).toBe("https://media.fixture");
  expect(forwardUrl.pathname).toBe("/callback");
  expect(forwardUrl.searchParams.get("next")).toBe("/library");
  expect(forwardUrl.searchParams.get("plex_login")).toBe("login-123");

  // Crafted loginId values remain query-encoded and cannot escape returnUrl origin.
  const crafted = await withPath.createPin("https://evil.invalid/?steal=1");
  const craftedForward = new URL(
    new URLSearchParams(new URL(crafted.authorizationUrl).hash.slice(2)).get(
      "forwardUrl",
    ) ?? "",
  );
  expect(craftedForward.origin).toBe("https://media.fixture");
  expect(craftedForward.searchParams.get("plex_login")).toBe(
    "https://evil.invalid/?steal=1",
  );

  // Without loginId, plex_login is omitted.
  const withoutId = await pinFixture("https://media.fixture/").createPin();
  const bareForward = new URL(
    new URLSearchParams(new URL(withoutId.authorizationUrl).hash.slice(2)).get(
      "forwardUrl",
    ) ?? "",
  );
  expect(bareForward.toString()).toBe("https://media.fixture/");
  expect(bareForward.searchParams.has("plex_login")).toBe(false);

  // Non-HTTP(S) returnUrl fails closed.
  await expect(
    pinFixture("ftp://media.fixture/").createPin("login-123"),
  ).rejects.toMatchObject({
    code: "invalid_return_url",
    status: 503,
  });
});
