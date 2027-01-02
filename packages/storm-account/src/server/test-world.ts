import { createHmac } from "node:crypto";
import { createTRPCClient, httpLink, routerType } from "@trpc/client";
import { tmpdir } from "node:os";
import { afterAll, beforeAll, vi } from "vitest";
import { z } from "zod";
import { LOGIN_TTL_SECONDS, SESSION_COOKIE } from "./auth.ts";
import { ChangeQueue } from "./change-queue.ts";
import { Codes } from "./codes/codes.ts";
import { Discord } from "./trips/discord.ts";
import { Forum } from "./trips/forum.ts";
import { internalApp } from "./internal.ts";
import { publicApp } from "./public.ts";
import type { ForumAccountRouter } from "./rpc.ts";
import { AccountStore } from "./store.ts";

export const TIME = 1_800_000_000;
export const ORIGIN = "https://account.example.com";
export const CLIENT_SECRET = "made-up-client-secret";
export const ACCESS_TOKEN = "made-up-access-token";
export const DISCORD_ID = "100000000000000001";
export const PLAYER = "11111111-1111-4111-8111-111111111111";
export const INTERNAL_TOKEN = "made-up-internal-token";
export const FORUM_ORIGIN = "https://forum.example.com";
export const FORUM_SECRET = "made-up-forum-client-secret-of-length";
export const PASS_KEY = "made-up-forum-pass-key-of-enough-length";
const HMAC_KEY = Buffer.alloc(32, 3);

const off = () => Promise.resolve(false);

/** For tests that need no codes. */
export function noCodes(store: AccountStore): Codes {
  return new Codes({
    store,
    linkKey: HMAC_KEY,
    enabled: { "sign-in": off, connect: off },
    now: () => TIME,
  });
}

export function signedLink(
  path: "/login" | "/connect",
  claims: Record<string, unknown>,
): string {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = createHmac("sha256", HMAC_KEY).update(payload);
  return `${path}?t=${payload}.${signature.digest("base64url")}`;
}

/** What the forum signs, in the way it signs it. */
export function signedByForum(
  claims: Record<string, unknown>,
  key = PASS_KEY,
): string {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = createHmac("sha256", key).update(payload);
  return `${payload}.${signature.digest("base64url")}`;
}

/** Writes a made-up build for the tests in this file, and returns its folder. */
export function builtClient(files: Record<string, string>): string {
  const root = `${tmpdir()}/storm-account-${crypto.randomUUID()}/client`;
  beforeAll(async () => {
    for (const [name, text] of Object.entries(files))
      await Bun.write(`${root}/${name}`, text);
  });
  afterAll(async () => {
    for (const name of Object.keys(files))
      await Bun.file(`${root}/${name}`).delete();
  });
  return root;
}

/** The public site, a clock, and a pretend Discord. */
export class World {
  clock = TIME;
  flag = true;
  forumFlag = true;
  redesigned = false;
  readonly store = new AccountStore(":memory:", TIME);
  readonly reported = vi.fn<(error: unknown) => void>();
  /** What Discord received. */
  readonly sent: { url: string; init: RequestInit }[] = [];
  /** Who Discord says is there. */
  user: Record<string, unknown> = {
    id: DISCORD_ID,
    username: "made_up",
    global_name: "Made Up",
  };
  readonly codes = new Codes({
    store: this.store,
    linkKey: HMAC_KEY,
    enabled: {
      "sign-in": () => Promise.resolve(this.site),
      connect: async () => this.site && (await this.readFlag()),
    },
    now: () => this.clock,
  });
  site = true;
  readonly clientRoot: string;
  readonly game = internalApp(
    new ChangeQueue(this.store),
    INTERNAL_TOKEN,
    this.codes,
  );
  app: ReturnType<World["build"]>;

  constructor(clientRoot = "/missing-test-client") {
    this.clientRoot = clientRoot;
    this.app = this.build();
  }

  answer: (url: string) => Response | Promise<Response> = (url) =>
    url.endsWith("/oauth2/token")
      ? Response.json({ access_token: ACCESS_TOKEN, token_type: "Bearer" })
      : Response.json(this.user);

  readFlag = () => Promise.resolve(this.flag);

  /** Someone signed in with a link from the game. */
  async player(id = PLAYER): Promise<Browser> {
    const browser = new Browser(this);
    await browser.go(this.link("/login", id));
    this.clock += 1;
    return browser;
  }

  /** A player who connected this forum user. */
  async forumPlayer(member: number): Promise<Browser> {
    const browser = await this.player();
    await browser.rpc().forum.startLink.mutate();
    await browser.go(this.link("/connect"));
    await browser.go(await browser.proveForum(member));
    const status = await browser.confirmChange();
    if (status !== "linked") throw new Error(`Not connected: ${status}`);
    return browser;
  }

  /** Someone signed in with Discord. */
  async discordUser(id = DISCORD_ID, username = "made_up"): Promise<Browser> {
    this.user = { id, username };
    const browser = new Browser(this);
    await browser.go(await browser.startSignIn());
    this.clock += 1;
    return browser;
  }

  build(
    secret: string | null = CLIENT_SECRET,
    passKey: string | null = PASS_KEY,
    forumSecret: string | null = FORUM_SECRET,
  ) {
    return publicApp({
      queue: new ChangeQueue(this.store),
      origin: ORIGIN,
      loginKey: HMAC_KEY,
      clientRoot: this.clientRoot,
      now: () => this.clock,
      codes: this.codes,
      enabled: () => Promise.resolve(this.site),
      redesigned: () => Promise.resolve(this.redesigned),
      ...(forumSecret === null ? {} : { forumClientSecret: forumSecret }),
      connections: {
        enabled: () => this.readFlag(),
        report: this.reported,
        ...(passKey === null
          ? {}
          : {
              forum: {
                enabled: () => Promise.resolve(this.forumFlag),
                site: new Forum({
                  passKey,
                  origin: FORUM_ORIGIN,
                  accountOrigin: ORIGIN,
                }),
              },
            }),
        discord:
          secret === null
            ? null
            : new Discord({
                secret,
                origin: ORIGIN,
                request: async (url, init) => {
                  this.sent.push({ url, init });
                  return this.answer(url);
                },
              }),
      },
    });
  }

  link(
    path: "/login" | "/connect",
    playerId = PLAYER,
    changes: Record<string, unknown> = {},
  ): string {
    return signedLink(path, {
      version: 1,
      ...(path === "/connect" ? { purpose: "connect" } : {}),
      playerId,
      nonce: crypto.randomUUID(),
      issuedAt: this.clock,
      expiresAt: this.clock + LOGIN_TTL_SECONDS,
      ...changes,
    });
  }
}

let browsers = 0;

/** Keeps cookies as a browser would. Each one is on a network of its own. */
export class Browser {
  readonly cookies = new Map<string, string>();
  readonly world: World;
  /** What Cloudflare says, or null when a request did not come through it. */
  address: string | null = `2001:db8:${(++browsers).toString(16)}::1`;

  constructor(world: World) {
    this.world = world;
  }

  async send(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    const cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookie !== "") headers.set("cookie", cookie);
    if (this.address !== null) headers.set("cf-connecting-ip", this.address);
    const response = await this.world.app.request(path, { ...init, headers });
    for (const line of response.headers.getSetCookie()) {
      const [pair = "", ...attributes] = line.split("; ");
      const [name = "", value = ""] = pair.split("=");
      if (attributes.includes("Max-Age=0")) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return response;
  }

  async go(path: string): Promise<string | null> {
    const response = await this.send(path);
    return response.headers.get("Location");
  }

  rpc(origin = ORIGIN) {
    return createTRPCClient({
      router: routerType<ForumAccountRouter>(),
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

  /** Where Discord sends the browser back after `url`. */
  back(url: string, changes: Record<string, string | null> = {}): string {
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

  async startSignIn(changes: Record<string, string | null> = {}) {
    const { url } = await this.rpc().startDiscordSignIn.mutate();
    return this.back(url, changes);
  }

  async startProof(changes: Record<string, string | null> = {}) {
    const { url } = await this.rpc().connections.proveWithDiscord.mutate();
    return this.back(url, changes);
  }

  /** Where the forum sends this browser back after `url`, as this forum user. */
  passFrom(
    url: string,
    user: number,
    changes: Record<string, unknown> = {},
  ): string {
    const pass = signedByForum({
      iss: FORUM_ORIGIN,
      aud: ORIGIN,
      purpose: "storm-account-login",
      state: new URL(url).searchParams.get("state"),
      nonce: crypto.randomUUID().replaceAll("-", ""),
      sub: user,
      username: "made_up_member",
      iat: this.world.clock,
      exp: this.world.clock + 60,
      ...changes,
    });
    return `/login/forum/callback?pass=${pass}`;
  }

  async startForum(user: number, changes: Record<string, unknown> = {}) {
    const { url } = await this.rpc().forum.startSignIn.mutate();
    return this.passFrom(url, user, changes);
  }

  async proveForum(user: number) {
    const { url } = await this.rpc().forum.prove.mutate();
    return this.passFrom(url, user);
  }

  /** Confirms the change under way, and says what became of it. */
  async confirmChange() {
    const { connections } = this.rpc();
    const view = await connections.pending.query();
    const { status } = await connections.confirm.mutate({
      previewId: view?.preview?.id ?? "",
    });
    this.world.clock += 1;
    return status;
  }

  copy(): Browser {
    const twin = new Browser(this.world);
    for (const [name, value] of this.cookies) twin.cookies.set(name, value);
    return twin;
  }

  session() {
    return this.world.store.session(
      this.cookies.get(SESSION_COOKIE),
      this.world.clock,
    );
  }
}

/** What a browser's owner could read in the attempt cookie. */
export function attemptIn(payload: string) {
  return z
    .looseObject({ secret: z.string() })
    .parse(JSON.parse(Buffer.from(payload, "base64url").toString()));
}
