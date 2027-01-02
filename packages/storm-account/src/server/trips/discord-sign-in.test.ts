import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { ATTEMPT_COOKIE } from "./attempts.ts";
import { LOGIN_TTL_SECONDS, SESSION_COOKIE } from "#account/server/auth.ts";
import { DISCORD_CLIENT_ID } from "./discord.ts";
import type { AccountStore } from "#account/server/store.ts";
import {
  ACCESS_TOKEN,
  Browser,
  CLIENT_SECRET,
  DISCORD_ID,
  ORIGIN,
  PLAYER,
  TIME,
  World,
  attemptIn,
} from "#account/server/test-world.ts";

const EXPIRED = "/settings?login=expired";
const FAILED = "/settings?login=failed";
const OTHER_PLAYER = "22222222-2222-4222-8222-222222222222";

let world: World;
let store: AccountStore;

beforeEach(() => {
  world = new World();
  ({ store } = world);
});
afterEach(() => store.close());

describe("starting", () => {
  test("asks Discord only who the person is, with PKCE", async () => {
    const { url } = await new Browser(world).rpc().startDiscordSignIn.mutate();
    const { origin, pathname, searchParams } = new URL(url);
    expect(origin + pathname).toBe("https://discord.com/oauth2/authorize");
    expect(Object.fromEntries(searchParams)).toEqual({
      client_id: DISCORD_CLIENT_ID,
      response_type: "code",
      scope: "identify",
      redirect_uri: `${ORIGIN}/login/discord/callback`,
      state: expect.stringMatching(/^[\w-]{43}$/u),
      code_challenge: expect.stringMatching(/^[\w-]{43}$/u),
      code_challenge_method: "S256",
      prompt: "none",
    });
  });

  test("keeps the attempt in a short-lived cookie only this host can read", async () => {
    const response = await world.app.request("/api/trpc/startDiscordSignIn", {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const [cookie = "", ...others] = response.headers.getSetCookie();
    expect(others).toEqual([]);
    expect(cookie).toMatch(
      /^__Host-storm-attempt=.*Max-Age=600; Path=\/; HttpOnly; Secure; SameSite=Lax$/u,
    );
    // The secret in the cookie must not be what goes through the URL.
    const payload = cookie.slice(cookie.indexOf("=") + 1, cookie.indexOf("."));
    const { secret } = attemptIn(payload);
    expect(await response.text()).not.toContain(secret);
  });

  test("stores nothing", async () => {
    const writes = vi.spyOn(store, "useOnce");
    for (let i = 0; i < 20; i++) await new Browser(world).startSignIn();
    expect(writes).not.toHaveBeenCalled();
  });

  test.each(["https://unrelated.example", "null"])(
    "refuses a request from the origin %s",
    async (origin) => {
      const browser = new Browser(world);
      await expect(
        browser.rpc(origin).startDiscordSignIn.mutate(),
      ).rejects.toThrow();
      expect(browser.cookies.size).toBe(0);
    },
  );

  test("refuses a plain link, which any site could open", async () => {
    const response = await world.app.request("/api/trpc/startDiscordSignIn");
    expect(response.status).toBe(405);
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  test("fails loudly when the client secret is missing", async () => {
    world.app = world.build(null);
    await expect(new Browser(world).startSignIn()).rejects.toThrow(
      "not available",
    );
    await expect(new Browser(world).startSignIn()).rejects.toThrow(
      "not available",
    );
    // Once, because anyone can ask again and again.
    expect(world.reported).toHaveBeenCalledOnce();
  });
});

describe("the callback", () => {
  test("signs in, and finds the same account next time", async () => {
    const browser = new Browser(world);
    expect(await browser.go(await browser.startSignIn())).toBe("/settings");
    expect(browser.session()?.source).toEqual({
      kind: "discord",
      subject: DISCORD_ID,
    });
    expect(browser.cookies.has(ATTEMPT_COOKIE)).toBe(false);
    const other = new Browser(world);
    await other.send(await other.startSignIn());
    expect(other.session()?.accountId).toBe(browser.session()?.accountId);
    // The first device stays signed in.
    expect(browser.session()).not.toBeNull();
  });

  test("sends the verifier that matches the challenge, and a deadline", async () => {
    const browser = new Browser(world);
    const { url } = await browser.rpc().startDiscordSignIn.mutate();
    const query = new URL(url).searchParams;
    await browser.send(
      `/login/discord/callback?code=made-up-code&iss=https://discord.com&state=${query.get("state") ?? ""}`,
    );
    expect(world.sent.map((request) => request.url)).toEqual([
      "https://discord.com/api/v10/oauth2/token",
      "https://discord.com/api/v10/users/@me",
    ]);
    const body = z.instanceof(URLSearchParams).parse(world.sent[0]?.init.body);
    const verifier = body.get("code_verifier") ?? "";
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(
      query.get("code_challenge"),
    );
    expect(verifier).not.toBe(query.get("state"));
    expect(body.get("client_secret")).toBe(CLIENT_SECRET);
    for (const { init } of world.sent) {
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(init.redirect).toBe("error");
    }
  });

  test("accepts a state once", async () => {
    const browser = new Browser(world);
    const back = await browser.startSignIn();
    const cookies = new Map(browser.cookies);
    await browser.send(back);
    const replay = new Browser(world);
    for (const [name, value] of cookies) replay.cookies.set(name, value);
    expect(await replay.go(back)).toBe(EXPIRED);
    expect(replay.session()).toBeNull();
    expect(world.sent).toHaveLength(2);
  });

  test("accepts one of two simultaneous uses", async () => {
    const browser = new Browser(world);
    const back = await browser.startSignIn();
    const twin = new Browser(world);
    for (const [name, value] of browser.cookies) twin.cookies.set(name, value);
    const places = await Promise.all([browser.go(back), twin.go(back)]);
    expect(new Set(places)).toEqual(new Set(["/settings", EXPIRED]));
    expect(world.sent).toHaveLength(2);
  });

  test("uses the state up even when Discord then fails", async () => {
    const browser = new Browser(world);
    const back = await browser.startSignIn();
    const cookies = new Map(browser.cookies);
    world.answer = () => new Response(null, { status: 503 });
    expect(await browser.go(back)).toBe(FAILED);
    for (const [name, value] of cookies) browser.cookies.set(name, value);
    expect(await browser.go(back)).toBe(EXPIRED);
  });

  test("refuses an expired state", async () => {
    const browser = new Browser(world);
    const back = await browser.startSignIn();
    world.clock += LOGIN_TTL_SECONDS;
    expect(await browser.go(back)).toBe(EXPIRED);
    expect(world.sent).toEqual([]);
  });

  test("refuses an attempt that expires while Discord answers", async () => {
    const browser = new Browser(world);
    const back = await browser.startSignIn();
    const normal = world.answer;
    world.answer = (url) => {
      world.clock = TIME + LOGIN_TTL_SECONDS;
      return normal(url);
    };
    expect(await browser.go(back)).toBe(EXPIRED);
    expect(browser.session()).toBeNull();
  });

  test("refuses a sign-in begun before that Discord user was cut off", async () => {
    const browser = new Browser(world);
    const back = await browser.startSignIn();
    store.accounts.endSessionsFrom(
      { kind: "discord", subject: DISCORD_ID },
      {
        issuedThrough: TIME + 5,
        startedBefore: TIME + 6,
        endsRemovals: true,
      },
      TIME + 5,
    );
    // The person approves later, which must not make the attempt newer.
    world.clock = TIME + 10;
    expect(await browser.go(back)).toBe(EXPIRED);
    expect(browser.session()).toBeNull();
  });

  test("refuses a callback in a browser that did not start it", async () => {
    const attacker = new Browser(world);
    const back = await attacker.startSignIn();
    const nothing = new Browser(world);
    expect(await nothing.go(back)).toBe(EXPIRED);
    // This one has its own attempt, which must survive.
    const victim = new Browser(world);
    const own = await victim.startSignIn();
    expect(await victim.go(back)).toBe(EXPIRED);
    expect(world.sent).toEqual([]);
    expect(await victim.go(own)).toBe("/settings");
  });

  test.each([
    ["a forged state", { state: "A".repeat(43) }],
    ["no state", { state: null }],
  ])("refuses %s", async (_, changes) => {
    const browser = new Browser(world);
    expect(await browser.go(await browser.startSignIn(changes))).toBe(EXPIRED);
    expect(world.sent).toEqual([]);
  });

  test("refuses a cookie this server did not sign", async () => {
    const browser = new Browser(world);
    const back = await browser.startSignIn();
    const [payload = ""] = (browser.cookies.get(ATTEMPT_COOKIE) ?? "").split(
      ".",
    );
    const attempt = attemptIn(payload);
    const later = Buffer.from(
      JSON.stringify({ ...attempt, expiresAt: TIME + 9999 }),
    ).toString("base64url");
    const signature = browser.cookies.get(ATTEMPT_COOKIE)?.split(".")[1];
    browser.cookies.set(ATTEMPT_COOKIE, `${later}.${signature ?? ""}`);
    expect(await browser.go(back)).toBe(EXPIRED);
    // Nor does one from before a restart work.
    const waiting = new Browser(world);
    const old = await waiting.startSignIn();
    world.app = world.build();
    expect(await waiting.go(old)).toBe(EXPIRED);
  });

  test.each([
    ["another issuer", { iss: "https://unrelated.example" }, FAILED],
    ["no issuer", { iss: null }, FAILED],
    ["no code", { code: null }, FAILED],
    ["an impossible code", { code: "a b" }, FAILED],
    [
      "a refusal by the person",
      { code: null, error: "access_denied" },
      "/settings?login=cancelled",
    ],
  ])("stops at %s without calling Discord", async (_, changes, place) => {
    const browser = new Browser(world);
    expect(await browser.go(await browser.startSignIn(changes))).toBe(place);
    expect(world.sent).toEqual([]);
    expect(browser.session()).toBeNull();
  });

  test("never sends the browser where the request asks", async () => {
    const browser = new Browser(world);
    const back = await browser.startSignIn({
      next: "https://unrelated.example",
      return_to: "//unrelated.example",
      redirect_uri: "https://unrelated.example",
    });
    expect(await browser.go(back)).toBe("/settings");
  });

  test("does nothing for a prefetch", async () => {
    const browser = new Browser(world);
    const back = await browser.startSignIn();
    const early = await browser.send(back, {
      headers: { "Sec-Purpose": "prefetch" },
    });
    expect(early.status).toBe(204);
    expect(await browser.go(back)).toBe("/settings");
  });

  test("ends the session it replaces and changes no account", async () => {
    const browser = new Browser(world);
    await browser.send(world.link("/login"));
    const old = browser.cookies.get(SESSION_COOKIE);
    const before = browser.session();
    await browser.send(await browser.startSignIn());
    expect(browser.session()?.accountId).not.toBe(before?.accountId);
    expect(store.session(old, world.clock)).toBeNull();
    if (before === null) throw new Error("Expected a Minecraft session");
    // Signing in never links the two.
    expect(store.accounts.identities(before.accountId)).toEqual([
      { kind: "minecraft", subject: PLAYER },
    ]);
  });
});

describe("what leaks", () => {
  test.each([
    ["refused code", () => new Response("secret body", { status: 400 }), 0],
    ["refused client", () => new Response("secret body", { status: 401 }), 1],
    ["strange answer", () => Response.json({ secret: "secret body" }), 1],
    ["not JSON", () => new Response("secret body"), 1],
    ["lost connection", () => Promise.reject(new Error("secret body")), 1],
  ])("a %s is reported without its content", async (_, fail, reports) => {
    const logged = vi.spyOn(console, "error");
    world.answer = fail;
    const browser = new Browser(world);
    expect(await browser.go(await browser.startSignIn())).toBe(FAILED);
    expect(world.reported).toHaveBeenCalledTimes(reports);
    const seen = JSON.stringify([
      world.reported.mock.calls.map(([error]) =>
        error instanceof Error ? [error.message, error.cause] : error,
      ),
      logged.mock.calls,
    ]);
    logged.mockRestore();
    for (const secret of ["secret body", "made-up", DISCORD_ID])
      expect(seen).not.toContain(secret);
  });

  test.each([
    { id: "12", username: "made_up" },
    { id: DISCORD_ID, username: "a".repeat(33) },
    { id: Number(DISCORD_ID), username: "made_up" },
  ])("a user it cannot understand is refused: %o", async (strange) => {
    world.user = strange;
    const browser = new Browser(world);
    expect(await browser.go(await browser.startSignIn())).toBe(FAILED);
    expect(browser.session()).toBeNull();
  });

  test("no response holds the Discord ID, username or token", async () => {
    const browser = new Browser(world);
    const callback = await browser.send(await browser.startSignIn());
    const session = await browser.send("/api/trpc/session");
    const seen = [
      await callback.text(),
      JSON.stringify([...callback.headers]),
      await session.text(),
    ].join("\n");
    for (const secret of [DISCORD_ID, "made_up", ACCESS_TOKEN, CLIENT_SECRET])
      expect(seen).not.toContain(secret);
  });
});

/** Puts a player on the browser's Discord account, which no route can do yet. */
function linkPlayer(browser: Browser, subject: string): void {
  const token = browser.cookies.get(SESSION_COOKIE) ?? "";
  const times = { issuedAt: world.clock, expiresAt: world.clock + 60 };
  const result = store.accounts.link(
    token,
    {
      own: {
        ...times,
        nonce: crypto.randomUUID(),
        identity: { kind: "discord", subject: DISCORD_ID },
      },
      added: {
        ...times,
        nonce: crypto.randomUUID(),
        identity: { kind: "minecraft", subject },
      },
    },
    world.clock,
  );
  if (result.status !== "linked") throw new Error(result.status);
  browser.cookies.set(SESSION_COOKIE, result.session.token);
}

describe("with the flag off", () => {
  test("the route and the procedure are as unknown as made-up ones", async () => {
    const browser = new Browser(world);
    const back = await browser.startSignIn();
    world.flag = false;
    const read = async (path: string, init?: RequestInit) => {
      const response = await browser.send(path, init);
      return [response.status, await response.text()] as const;
    };
    const missing = await read("/login/made-up");
    expect(missing[0]).toBe(404);
    expect(await read(back)).toEqual(missing);
    const post = {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: "{}",
    };
    const [status, body] = await read("/api/trpc/startDiscordSignIn", post);
    const [madeUpStatus, madeUpBody] = await read("/api/trpc/madeUp", post);
    expect([status, body.replaceAll("startDiscordSignIn", "madeUp")]).toEqual([
      madeUpStatus,
      madeUpBody,
    ]);
    expect(status).toBe(404);
    expect(world.sent).toEqual([]);
  });

  test("Discord sessions are refused, and work again once it is back on", async () => {
    const browser = new Browser(world);
    await browser.send(await browser.startSignIn());
    linkPlayer(browser, OTHER_PLAYER);
    const session = () => browser.rpc().session.query();
    expect(await session()).toMatchObject({ playerId: OTHER_PLAYER });
    world.flag = false;
    expect(await session()).toBeNull();
    await expect(
      browser.rpc().settings.query({ playerId: OTHER_PLAYER }),
    ).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
    world.flag = true;
    expect(await session()).toMatchObject({ playerId: OTHER_PLAYER });
  });

  test("a refused Discord session does not make a sign-in link ask", async () => {
    const browser = new Browser(world);
    await browser.send(await browser.startSignIn());
    world.flag = false;
    expect(await browser.go(world.link("/login"))).toBe("/settings");
    expect(browser.session()?.source.kind).toBe("minecraft");
  });

  test.each([true, false])(
    "signing in from Minecraft is the same when it is %s",
    async (on) => {
      world.flag = on;
      const browser = new Browser(world);
      const link = world.link("/login");
      const response = await browser.send(link);
      expect([response.status, response.headers.get("Location")]).toEqual([
        303,
        "/settings",
      ]);
      expect(response.headers.getSetCookie()).toHaveLength(1);
      expect(await browser.rpc().session.query()).toEqual({
        playerId: PLAYER,
        playerName: null,
      });
      expect(await new Browser(world).go(link)).toBe(EXPIRED);
    },
  );
});
