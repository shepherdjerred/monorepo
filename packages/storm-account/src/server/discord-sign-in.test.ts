import { createHash, createHmac } from "node:crypto";
import { createTRPCClient, httpLink, routerType } from "@trpc/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { ATTEMPT_COOKIE } from "./attempts.ts";
import { LOGIN_TTL_SECONDS, SESSION_COOKIE } from "./auth.ts";
import { ChangeQueue } from "./change-queue.ts";
import { DISCORD_CLIENT_ID, Discord } from "./discord.ts";
import { publicApp } from "./public.ts";
import type { ConnectedAccountRouter } from "./rpc.ts";
import { AccountStore } from "./store.ts";

const reported = vi.fn<(error: unknown) => void>();

const TIME = 1_800_000_000;
const ORIGIN = "https://account.example.com";
const SECRET = "made-up-client-secret";
const ACCESS_TOKEN = "made-up-access-token";
const DISCORD_ID = "100000000000000001";
const PLAYER = "11111111-1111-4111-8111-111111111111";
const OTHER_PLAYER = "22222222-2222-4222-8222-222222222222";
const HMAC_KEY = Buffer.alloc(32, 3);
const EXPIRED = "/settings?login=expired";
const FAILED = "/settings?login=failed";

let clock: number;
let flag: boolean;
let store: AccountStore;
let app: ReturnType<typeof publicApp>;
/** What the pretend Discord received, and what it answers. */
let sent: { url: string; init: RequestInit }[];
let user: Record<string, unknown>;
let answer: (url: string) => Response | Promise<Response>;

function build(secret: string | null = SECRET) {
  return publicApp({
    queue: new ChangeQueue(store),
    origin: ORIGIN,
    loginKey: HMAC_KEY,
    clientRoot: "/missing-test-client",
    now: () => clock,
    enabled: async () => true,
    connections: {
      enabled: async () => flag,
      report: reported,
      discord:
        secret === null
          ? null
          : new Discord({
              secret,
              origin: ORIGIN,
              request: async (url, init) => {
                sent.push({ url, init });
                return answer(url);
              },
            }),
    },
  });
}

beforeEach(() => {
  clock = TIME;
  flag = true;
  sent = [];
  user = { id: DISCORD_ID, username: "made_up", global_name: "Made Up" };
  answer = (url) =>
    url.endsWith("/oauth2/token")
      ? Response.json({ access_token: ACCESS_TOKEN, token_type: "Bearer" })
      : Response.json(user);
  store = new AccountStore(":memory:", TIME);
  app = build();
  reported.mockClear();
});
afterEach(() => store.close());

/** Keeps cookies as a browser would. */
class Browser {
  readonly cookies = new Map<string, string>();

  async send(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    const cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookie !== "") headers.set("cookie", cookie);
    const response = await app.request(path, { ...init, headers });
    for (const line of response.headers.getSetCookie()) {
      const [pair = "", ...attributes] = line.split("; ");
      const [name = "", value = ""] = pair.split("=");
      if (attributes.includes("Max-Age=0")) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return response;
  }

  rpc(origin = ORIGIN) {
    return createTRPCClient({
      router: routerType<ConnectedAccountRouter>(),
      links: [
        httpLink({
          url: `${ORIGIN}/api/trpc`,
          headers: { origin },
          fetch: async (input, init) =>
            this.send(new Request(input).url, {
              method: init?.method ?? "GET",
              headers: new Headers(init?.headers),
              ...(typeof init?.body === "string" ? { body: init.body } : {}),
            }),
        }),
      ],
    });
  }

  /** Starts a sign-in and returns where Discord would send the browser back. */
  async start(changes: Record<string, string | null> = {}): Promise<string> {
    const { url } = await this.rpc().startDiscordSignIn.mutate();
    const query = new URLSearchParams({
      code: "made-up-code",
      state: new URL(url).searchParams.get("state") ?? "",
      iss: "https://discord.com",
    });
    for (const [name, value] of Object.entries(changes))
      if (value === null) query.delete(name);
      else query.set(name, value);
    return `/login/discord/callback?${query.toString()}`;
  }

  session() {
    return store.session(this.cookies.get(SESSION_COOKIE), clock);
  }
}

/** What a browser's owner could read in the attempt cookie. */
function attemptIn(payload: string) {
  return z
    .looseObject({ secret: z.string() })
    .parse(JSON.parse(Buffer.from(payload, "base64url").toString()));
}

async function location(response: Promise<Response>): Promise<string | null> {
  const { headers } = await response;
  return headers.get("Location");
}

function minecraftLink(nonce: string = crypto.randomUUID()): string {
  const claims = {
    version: 1,
    playerId: PLAYER,
    nonce,
    issuedAt: clock,
    expiresAt: clock + LOGIN_TTL_SECONDS,
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = createHmac("sha256", HMAC_KEY).update(payload);
  return `/login?t=${payload}.${signature.digest("base64url")}`;
}

describe("starting", () => {
  test("asks Discord only who the person is, with PKCE", async () => {
    const { url } = await new Browser().rpc().startDiscordSignIn.mutate();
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
    const response = await app.request("/api/trpc/startDiscordSignIn", {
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
    for (let i = 0; i < 20; i++) await new Browser().start();
    expect(writes).not.toHaveBeenCalled();
  });

  test.each(["https://unrelated.example", "null"])(
    "refuses a request from the origin %s",
    async (origin) => {
      const browser = new Browser();
      await expect(
        browser.rpc(origin).startDiscordSignIn.mutate(),
      ).rejects.toThrow();
      expect(browser.cookies.size).toBe(0);
    },
  );

  test("refuses a plain link, which any site could open", async () => {
    const response = await app.request("/api/trpc/startDiscordSignIn");
    expect(response.status).toBe(405);
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  test("fails loudly when the client secret is missing", async () => {
    app = build(null);
    await expect(new Browser().start()).rejects.toThrow("not available");
    await expect(new Browser().start()).rejects.toThrow("not available");
    // Once, because anyone can ask again and again.
    expect(reported).toHaveBeenCalledOnce();
  });
});

describe("the callback", () => {
  test("signs in, and finds the same account next time", async () => {
    const browser = new Browser();
    expect(await location(browser.send(await browser.start()))).toBe(
      "/settings",
    );
    expect(browser.session()?.source).toEqual({
      kind: "discord",
      subject: DISCORD_ID,
    });
    expect(browser.cookies.has(ATTEMPT_COOKIE)).toBe(false);
    const other = new Browser();
    await other.send(await other.start());
    expect(other.session()?.accountId).toBe(browser.session()?.accountId);
    // The first device stays signed in.
    expect(browser.session()).not.toBeNull();
  });

  test("sends the verifier that matches the challenge, and a deadline", async () => {
    const browser = new Browser();
    const { url } = await browser.rpc().startDiscordSignIn.mutate();
    const query = new URL(url).searchParams;
    await browser.send(
      `/login/discord/callback?code=made-up-code&iss=https://discord.com&state=${query.get("state") ?? ""}`,
    );
    expect(sent.map((request) => request.url)).toEqual([
      "https://discord.com/api/v10/oauth2/token",
      "https://discord.com/api/v10/users/@me",
    ]);
    const body = z.instanceof(URLSearchParams).parse(sent[0]?.init.body);
    const verifier = body.get("code_verifier") ?? "";
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(
      query.get("code_challenge"),
    );
    expect(verifier).not.toBe(query.get("state"));
    expect(body.get("client_secret")).toBe(SECRET);
    for (const { init } of sent) {
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(init.redirect).toBe("error");
    }
  });

  test("accepts a state once", async () => {
    const browser = new Browser();
    const back = await browser.start();
    const cookies = new Map(browser.cookies);
    await browser.send(back);
    const replay = new Browser();
    for (const [name, value] of cookies) replay.cookies.set(name, value);
    expect(await location(replay.send(back))).toBe(EXPIRED);
    expect(replay.session()).toBeNull();
    expect(sent).toHaveLength(2);
  });

  test("accepts one of two simultaneous uses", async () => {
    const browser = new Browser();
    const back = await browser.start();
    const twin = new Browser();
    for (const [name, value] of browser.cookies) twin.cookies.set(name, value);
    const places = await Promise.all([
      location(browser.send(back)),
      location(twin.send(back)),
    ]);
    expect(new Set(places)).toEqual(new Set(["/settings", EXPIRED]));
    expect(sent).toHaveLength(2);
  });

  test("uses the state up even when Discord then fails", async () => {
    const browser = new Browser();
    const back = await browser.start();
    const cookies = new Map(browser.cookies);
    answer = () => new Response(null, { status: 503 });
    expect(await location(browser.send(back))).toBe(FAILED);
    for (const [name, value] of cookies) browser.cookies.set(name, value);
    expect(await location(browser.send(back))).toBe(EXPIRED);
  });

  test("refuses an expired state", async () => {
    const browser = new Browser();
    const back = await browser.start();
    clock += LOGIN_TTL_SECONDS;
    expect(await location(browser.send(back))).toBe(EXPIRED);
    expect(sent).toEqual([]);
  });

  test("refuses an attempt that expires while Discord answers", async () => {
    const browser = new Browser();
    const back = await browser.start();
    const normal = answer;
    answer = (url) => {
      clock = TIME + LOGIN_TTL_SECONDS;
      return normal(url);
    };
    expect(await location(browser.send(back))).toBe(EXPIRED);
    expect(browser.session()).toBeNull();
  });

  test("refuses a sign-in begun before that Discord user was cut off", async () => {
    const browser = new Browser();
    const back = await browser.start();
    store.accounts.endSessionsFrom(
      { kind: "discord", subject: DISCORD_ID },
      { issuedThrough: TIME + 5, now: TIME + 5 },
    );
    // The person approves later, which must not make the attempt newer.
    clock = TIME + 10;
    expect(await location(browser.send(back))).toBe(EXPIRED);
    expect(browser.session()).toBeNull();
  });

  test("refuses a callback in a browser that did not start it", async () => {
    const attacker = new Browser();
    const back = await attacker.start();
    const nothing = new Browser();
    expect(await location(nothing.send(back))).toBe(EXPIRED);
    // This one has its own attempt, which must survive.
    const victim = new Browser();
    const own = await victim.start();
    expect(await location(victim.send(back))).toBe(EXPIRED);
    expect(sent).toEqual([]);
    expect(await location(victim.send(own))).toBe("/settings");
  });

  test.each([
    ["a forged state", { state: "A".repeat(43) }],
    ["no state", { state: null }],
  ])("refuses %s", async (_, changes) => {
    const browser = new Browser();
    expect(await location(browser.send(await browser.start(changes)))).toBe(
      EXPIRED,
    );
    expect(sent).toEqual([]);
  });

  test("refuses a cookie this server did not sign", async () => {
    const browser = new Browser();
    const back = await browser.start();
    const [payload = ""] = (browser.cookies.get(ATTEMPT_COOKIE) ?? "").split(
      ".",
    );
    const attempt = attemptIn(payload);
    const later = Buffer.from(
      JSON.stringify({ ...attempt, expiresAt: TIME + 9999 }),
    ).toString("base64url");
    const signature = browser.cookies.get(ATTEMPT_COOKIE)?.split(".")[1];
    browser.cookies.set(ATTEMPT_COOKIE, `${later}.${signature ?? ""}`);
    expect(await location(browser.send(back))).toBe(EXPIRED);
    // Nor does one from before a restart work.
    const waiting = new Browser();
    const old = await waiting.start();
    app = build();
    expect(await location(waiting.send(old))).toBe(EXPIRED);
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
    const browser = new Browser();
    expect(await location(browser.send(await browser.start(changes)))).toBe(
      place,
    );
    expect(sent).toEqual([]);
    expect(browser.session()).toBeNull();
  });

  test("never sends the browser where the request asks", async () => {
    const browser = new Browser();
    const back = await browser.start({
      next: "https://unrelated.example",
      return_to: "//unrelated.example",
      redirect_uri: "https://unrelated.example",
    });
    expect(await location(browser.send(back))).toBe("/settings");
  });

  test("does nothing for a prefetch", async () => {
    const browser = new Browser();
    const back = await browser.start();
    const early = await browser.send(back, {
      headers: { "Sec-Purpose": "prefetch" },
    });
    expect(early.status).toBe(204);
    expect(await location(browser.send(back))).toBe("/settings");
  });

  test("ends the session it replaces and changes no account", async () => {
    const browser = new Browser();
    await browser.send(minecraftLink());
    const old = browser.cookies.get(SESSION_COOKIE);
    const before = browser.session();
    await browser.send(await browser.start());
    expect(browser.session()?.accountId).not.toBe(before?.accountId);
    expect(store.session(old, clock)).toBeNull();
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
    answer = fail;
    const browser = new Browser();
    expect(await location(browser.send(await browser.start()))).toBe(FAILED);
    expect(reported).toHaveBeenCalledTimes(reports);
    const seen = JSON.stringify([
      reported.mock.calls.map(([error]) =>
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
    user = strange;
    const browser = new Browser();
    expect(await location(browser.send(await browser.start()))).toBe(FAILED);
    expect(browser.session()).toBeNull();
  });

  test("no response holds the Discord ID, username or token", async () => {
    const browser = new Browser();
    const callback = await browser.send(await browser.start());
    const session = await browser.send("/api/trpc/session");
    const seen = [
      await callback.text(),
      JSON.stringify([...callback.headers]),
      await session.text(),
    ].join("\n");
    for (const secret of [DISCORD_ID, "made_up", ACCESS_TOKEN, SECRET])
      expect(seen).not.toContain(secret);
  });
});

/** Puts a player on the browser's Discord account, which no route can do yet. */
function linkPlayer(browser: Browser, subject: string): void {
  const token = browser.cookies.get(SESSION_COOKIE) ?? "";
  const times = { issuedAt: clock, expiresAt: clock + 60 };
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
    clock,
  );
  if (result.status !== "linked") throw new Error(result.status);
  browser.cookies.set(SESSION_COOKIE, result.session.token);
}

describe("with the flag off", () => {
  test("the route and the procedure are as unknown as made-up ones", async () => {
    const browser = new Browser();
    const back = await browser.start();
    flag = false;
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
    expect(sent).toEqual([]);
  });

  test("Discord sessions are refused, and work again once it is back on", async () => {
    const browser = new Browser();
    await browser.send(await browser.start());
    linkPlayer(browser, OTHER_PLAYER);
    const session = () => browser.rpc().session.query();
    expect(await session()).toMatchObject({ playerId: OTHER_PLAYER });
    flag = false;
    expect(await session()).toBeNull();
    await expect(
      browser.rpc().settings.query({ playerId: OTHER_PLAYER }),
    ).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
    flag = true;
    expect(await session()).toMatchObject({ playerId: OTHER_PLAYER });
  });

  test("a refused Discord session does not make a sign-in link ask", async () => {
    const browser = new Browser();
    await browser.send(await browser.start());
    flag = false;
    expect(await location(browser.send(minecraftLink()))).toBe("/settings");
    expect(browser.session()?.source.kind).toBe("minecraft");
  });

  test.each([true, false])(
    "signing in from Minecraft is the same when it is %s",
    async (on) => {
      flag = on;
      const browser = new Browser();
      const link = minecraftLink();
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
      expect(await location(new Browser().send(link))).toBe(EXPIRED);
    },
  );
});
