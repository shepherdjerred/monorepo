import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { SESSION_COOKIE } from "#account/server/auth.ts";
import {
  Browser,
  CLIENT_SECRET,
  FORUM_ORIGIN,
  FORUM_SECRET,
  ORIGIN,
  PASS_KEY,
  PLAYER,
  TIME,
  World,
  builtClient,
  signedByForum,
} from "#account/server/test-world.ts";

const MEMBER = 7_654_321;
const IDENTITY = { kind: "forum", subject: String(MEMBER) } as const;
const OTHER_PLAYER = "22222222-2222-4222-8222-222222222222";
const REDIRECT = `${FORUM_ORIGIN}/connected_account.php`;
const STATE = "s".repeat(32);
const SUBJECT = /^[\w-]{43}$/u;
const REQUEST = {
  response_type: "code",
  client_id: "storm-forum",
  redirect_uri: REDIRECT,
  state: STATE,
  // The forum's library sends these too.
  type: "web_server",
  scope: "",
};
const CLIENT = builtClient({
  "index.html": '<link rel="stylesheet" href="/assets/site.css">',
});

let world: World;
const warn = vi.spyOn(console, "warn").mockReturnValue();

beforeEach(() => {
  world = new World(CLIENT);
  world.clock = TIME + 100;
  warn.mockClear();
});
afterEach(() => world.store.close());

type Fields = Record<string, string | undefined>;
const encode = (fields: Fields) =>
  new URLSearchParams(
    Object.entries(fields).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, value]],
    ),
  ).toString();
const post = (
  browser: Browser,
  path: string,
  fields: Fields,
  origin?: string,
) =>
  browser.send(path, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...(origin === undefined ? {} : { origin }),
    },
    body: encode(fields),
  });
const open = (browser: Browser, changes: Fields = {}) =>
  browser.send(`/oauth/authorize?${encode({ ...REQUEST, ...changes })}`);

/** What the question's form would send. */
async function questionIn(response: Response): Promise<Fields> {
  const html = await response.text();
  return Object.fromEntries(
    [...html.matchAll(/type="hidden" name="(\w+)" value="([^"]*)"/gu)].map(
      ([, name = "", value]) => [name, value],
    ),
  );
}

/** Presses "Start", and proves the account as its owner would. */
async function prove(browser: Browser, proof?: string) {
  const fields = await questionIn(await open(browser));
  const page = await post(browser, "/oauth/authorize/prove", fields, ORIGIN);
  expect(page.status).toBe(200);
  const source = browser.session()?.source;
  await browser.go(
    proof ??
      (source?.kind === "discord"
        ? await browser.startProof()
        : world.link("/connect", source?.subject)),
  );
}

/** Asks, presses "Continue", and returns where the browser is sent. */
async function authorize(browser: Browser, changes: Fields = {}) {
  const first = await open(browser, changes);
  const html = await first.text();
  if (html.includes("Show that this Storm account is yours"))
    await prove(browser);
  const fields = await questionIn(await open(browser, changes));
  const response = await post(browser, "/oauth/authorize", fields, ORIGIN);
  expect(response.status).toBe(303);
  return new URL(response.headers.get("Location") ?? "");
}
async function codeFor(browser: Browser, changes: Fields = {}) {
  const back = await authorize(browser, changes);
  return back.searchParams.get("code") ?? "";
}

/** The forum's server, which has no cookies. */
const server = () => new Browser(world);
const exchange = (code: string, changes: Fields = {}) =>
  post(server(), "/oauth/token", {
    grant_type: "authorization_code",
    client_id: "storm-forum",
    client_secret: FORUM_SECRET,
    code,
    redirect_uri: REDIRECT,
    ...changes,
  });
async function redeem(code: string) {
  const response = await exchange(code);
  const reply = z
    .object({ access_token: z.string() })
    .parse(await response.json());
  return reply.access_token;
}
const tokenFor = async (browser: Browser) => redeem(await codeFor(browser));
const userinfo = (token: string) =>
  server().send("/oauth/userinfo", {
    headers: { authorization: `Bearer ${token}` },
  });
const Info = z.strictObject({
  sub: z.string().regex(SUBJECT),
  username: z.string().nullable(),
  forum_user_id: z.int().nullable(),
});
async function infoOf(browser: Browser) {
  const response = await userinfo(await tokenFor(browser));
  return Info.parse(await response.json());
}

const report = (
  sub: string,
  changes: Record<string, unknown> = {},
  key?: string,
) =>
  post(server(), "/oauth/forum-link", {
    report: signedByForum(
      {
        iss: FORUM_ORIGIN,
        aud: ORIGIN,
        purpose: "storm-account-forum-link",
        nonce: crypto.randomUUID().replaceAll("-", ""),
        sub,
        forum_user_id: MEMBER,
        iat: world.clock,
        exp: world.clock + 60,
        ...changes,
      },
      key,
    ),
  });
const owner = () => world.store.accounts.ownerOf(IDENTITY);

/** As the forum does: an ID it knows signs that member in. */
function forumSignsIn(known: Map<string, number>, info: z.infer<typeof Info>) {
  return info.forum_user_id ?? known.get(info.sub) ?? "a new member";
}

async function connected() {
  const browser = await world.player();
  const { sub } = await infoOf(browser);
  const linked = await report(sub);
  expect(linked.status).toBe(204);
  world.clock += 1;
  const known = new Map([[sub, MEMBER]]);
  expect(forumSignsIn(known, await infoOf(browser))).toBe(MEMBER);
  return { browser, known, sub };
}

/** The forum user leaves the account from the forum, without a session here. */
async function removeMember() {
  const member = new Browser(world);
  const { url } = await member.rpc().forum.startRemoval.mutate();
  await member.go(member.passFrom(url, MEMBER));
  const view = await member.rpc().forum.removal.query();
  await member.rpc().forum.confirmRemoval.mutate({ id: view?.id ?? "" });
  expect(owner()).toBeNull();
}

describe("asking before the browser goes back to the forum", () => {
  test("names the account, and sends a code only after the button", async () => {
    const browser = await world.player();
    world.store.replaceSnapshot(PLAYER, {
      version: 1,
      playerName: "MadeUpAlex",
      settings: {},
    });
    await prove(browser);
    const page = await open(browser);
    expect(page.status).toBe(200);
    const policy = page.headers.get("Content-Security-Policy") ?? "";
    expect(policy).toContain(`form-action 'self' ${FORUM_ORIGIN}`);
    expect(policy).toContain("frame-ancestors 'none'");
    expect(page.headers.get("Cache-Control")).toBe("no-store");
    const html = await page.clone().text();
    expect(html).toContain("Continue to The Storm Forum?");
    expect(html).toContain("Minecraft MadeUpAlex");
    const back = await authorize(browser);
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect([...back.searchParams.keys()]).toEqual(["code", "state"]);
    expect(back.searchParams.get("state")).toBe(STATE);
    expect(back.searchParams.get("code")).toMatch(SUBJECT);
  });

  test("lets only this page's forms go to the forum", async () => {
    const other = await server().send("/login");
    expect(other.headers.get("Content-Security-Policy")).not.toContain(
      FORUM_ORIGIN,
    );
  });

  test.each<[string, Fields]>([
    ["another client", { client_id: "other" }],
    ["another address", { redirect_uri: "https://unrelated.example/" }],
    ["an address below it", { redirect_uri: `${REDIRECT}/x` }],
    ["another flow", { response_type: "token" }],
    ["a short state", { state: "s".repeat(31) }],
    ["a long state", { state: "s".repeat(513) }],
    ["no state", { state: undefined }],
    ["a plain challenge", { code_challenge: "c".repeat(43) }],
    [
      "another challenge method",
      { code_challenge: "c".repeat(43), code_challenge_method: "plain" },
    ],
  ])("shows a page and never redirects for %s", async (_name, changes) => {
    const browser = await world.player();
    const page = await open(browser, changes);
    expect(page.status).toBe(400);
    expect(page.headers.get("Location")).toBeNull();
    const fields = await questionIn(await open(browser));
    const answer = await post(
      browser,
      "/oauth/authorize",
      { ...fields, ...changes },
      ORIGIN,
    );
    expect(answer.status).toBe(400);
  });

  test("asks a guest to sign in, and keeps the way back", async () => {
    const page = await open(new Browser(world));
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Sign in to your Storm account first");
    expect(html).toContain(`state=${STATE}`);
    expect(html).not.toContain("<form");
  });

  test("refuses a session that began with the forum", async () => {
    const browser = new Browser(world);
    await browser.go(await browser.startForum(MEMBER));
    const page = await open(browser);
    const html = await page.text();
    expect(html).toContain("signed in to Storm with the forum");
    const shown = createHash("sha256")
      .update(`${SESSION_COOKIE}:${browser.cookies.get(SESSION_COOKIE) ?? ""}`)
      .digest("hex");
    const answer = await post(
      browser,
      "/oauth/authorize",
      { ...REQUEST, shown },
      ORIGIN,
    );
    expect(answer.headers.get("Location")).toBeNull();
  });

  test.each([undefined, "https://unrelated.example", FORUM_ORIGIN, "null"])(
    "refuses an answer sent from %s",
    async (origin) => {
      const browser = await world.player();
      const fields = await questionIn(await open(browser));
      const answer = await post(browser, "/oauth/authorize", fields, origin);
      expect(answer.status).toBe(403);
    },
  );

  test("asks again if the browser changed accounts meanwhile", async () => {
    // The account it changes to needs no proof, so nothing else refuses this.
    await connected();
    const browser = await world.player(OTHER_PLAYER);
    const fields = await questionIn(await open(browser));
    await browser.send("/logout", {
      method: "POST",
      headers: { origin: ORIGIN },
    });
    await browser.go(world.link("/login"));
    const answer = await post(browser, "/oauth/authorize", fields, ORIGIN);
    expect(answer.status).toBe(200);
    expect(await answer.text()).toContain("Continue to The Storm Forum?");
  });

  test("sends its form once, with a script that is gone while it is off", async () => {
    const browser = await world.player();
    await prove(browser);
    const page = await open(browser);
    const path = /<script src="([^"]+)" defer>/u.exec(await page.text())?.[1];
    const script = await server().send(path ?? "");
    expect(script.headers.get("Content-Type")).toContain("text/javascript");
    expect(await script.text()).toContain("preventDefault");
    world.forumFlag = false;
    const gone = await server().send(path ?? "");
    expect(gone.status).toBe(404);
  });

  test("does not open inside another page", async () => {
    const browser = await world.player();
    const response = await browser.send(`/oauth/authorize?${encode(REQUEST)}`, {
      headers: { "sec-fetch-dest": "iframe" },
    });
    expect(response.status).toBe(403);
  });
});

/** Only a cookie was stolen, and nothing of the game or Discord. */
function thiefOf(browser: Browser): Browser {
  const thief = new Browser(world);
  thief.cookies.set(SESSION_COOKIE, browser.cookies.get(SESSION_COOKIE) ?? "");
  return thief;
}

describe("the first forum user of an account", () => {
  test.each(["player", "discordUser"] as const)(
    "cannot be added with the stolen session of a %s",
    async (kind) => {
      const victim = await world[kind]();
      const thief = thiefOf(victim);
      const page = await open(thief);
      const html = await page.clone().text();
      expect(html).toContain("Show that this Storm account is yours");
      const fields = await questionIn(page);
      for (let tries = 0; tries < 2; tries += 1) {
        const answer = await post(thief, "/oauth/authorize", fields, ORIGIN);
        expect(answer.status).toBe(200);
        expect(answer.headers.get("Location")).toBeNull();
        await post(thief, "/oauth/authorize/prove", fields, ORIGIN);
      }
      // Proofs of other people do not help.
      await thief.go(world.link("/connect", OTHER_PLAYER));
      world.user = { id: "100000000000000002", username: "intruder" };
      await thief.go(await thief.startProof());
      const last = await post(thief, "/oauth/authorize", fields, ORIGIN);
      expect(last.headers.get("Location")).toBeNull();
      // Nor does the report alone, even for someone who knows the ID.
      const accountId = victim.session()?.accountId ?? "";
      const sub = world.store.forumLinks.subjectOf(accountId, world.clock);
      const sent = await report(sub);
      expect(sent.status).toBe(409);
      expect(await sent.json()).toEqual({ error: "not-proven" });
      expect(owner()).toBeNull();
    },
  );

  test("cannot be added with the owner's own proof, in another browser", async () => {
    const victim = await world.player();
    await prove(victim);
    const thief = thiefOf(victim);
    const page = await open(thief);
    expect(await page.text()).toContain(
      "Show that this Storm account is yours",
    );
    const ready = await open(victim);
    expect(await ready.text()).toContain("Continue to The Storm Forum?");
  });

  test("needs a new proof, not the sign-in itself", async () => {
    const browser = await world.player();
    await prove(browser, world.link("/login"));
    const page = await open(browser);
    expect(await page.text()).toContain(
      "Show that this Storm account is yours",
    );
  });

  test("takes one proof for one trip", async () => {
    const browser = await world.player();
    const fields = await questionIn(await open(browser));
    await authorize(browser);
    const again = await post(browser, "/oauth/authorize", fields, ORIGIN);
    expect(again.headers.get("Location")).toBeNull();
  });

  test("cannot use the same link from the game again", async () => {
    const browser = await world.player();
    const link = world.link("/connect");
    await prove(browser, link);
    await codeFor(browser);
    await prove(browser, link);
    const page = await open(browser);
    expect(await page.text()).toContain(
      "Show that this Storm account is yours",
    );
  });

  test("is only for what this proof was asked for", async () => {
    const browser = await world.player();
    const fields = await questionIn(await open(browser));
    await browser.rpc().connections.startLink.mutate({ kind: "discord" });
    await browser.go(world.link("/connect"));
    const answer = await post(browser, "/oauth/authorize", fields, ORIGIN);
    expect(answer.headers.get("Location")).toBeNull();
  });

  test("needs a proof people can sign in with right now", async () => {
    const browser = await world.discordUser();
    await prove(browser);
    const fields = await questionIn(await open(browser));
    world.app = world.build(null);
    const answer = await post(browser, "/oauth/authorize", fields, ORIGIN);
    expect(answer.headers.get("Location")).toBeNull();
  });

  test("needs its own proof after the old one left during the trip", async () => {
    const { browser } = await connected();
    const code = await codeFor(thiefOf(browser));
    await removeMember();
    const response = await userinfo(await redeem(code));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "invalid_token" });
  });

  test("is refused until the forum used the code of that trip", async () => {
    const browser = await world.player();
    await codeFor(browser);
    const sub = world.store.forumLinks.subjectOf(
      browser.session()?.accountId ?? "",
      world.clock,
    );
    const early = await report(sub);
    expect(await early.json()).toEqual({ error: "not-proven" });
    await infoOf(browser);
    const sent = await report(sub);
    expect(sent.status).toBe(204);
  });

  test("leaves almost thirty minutes to join the forum", async () => {
    const { sub } = await infoOf(await world.player());
    world.clock += 1799;
    const sent = await report(sub);
    expect(sent.status).toBe(204);
  });

  test.each<[string, (browser: Browser) => Promise<unknown>]>([
    ["thirty minutes", () => Promise.resolve((world.clock += 1800))],
    [
      "signing out everywhere",
      (browser) => browser.rpc().connections.signOutEverywhere.mutate(),
    ],
  ])("is refused after %s", async (_name, wait) => {
    const browser = await world.player();
    const { sub } = await infoOf(browser);
    await wait(browser);
    const late = await report(sub);
    expect(await late.json()).toEqual({ error: "not-proven" });
    expect(owner()).toBeNull();
  });
});

describe("the link to an account's first forum user", () => {
  test("does not open to a session stolen before it", async () => {
    const victim = await world.player();
    const other = await world.player();
    const copies = [thiefOf(victim), thiefOf(other)];
    const unused = world.link("/login");
    const { sub } = await infoOf(victim);
    const added = await report(sub);
    expect(added.status).toBe(204);
    for (const thief of [...copies, other]) {
      const page = await open(thief);
      expect(await page.text()).toContain("Sign in to your Storm account");
    }
    // The browser that proved it stays, and the rest hear why.
    expect(victim.session()?.accountId).toBe(owner());
    expect(
      world.store.endReason(other.cookies.get(SESSION_COOKIE), world.clock),
    ).toBe("linked");
    // Nor does a sign-in link from before it.
    const late = new Browser(world);
    await late.go(unused);
    expect(late.session()).toBeNull();
  });

  test("leaves a copied session behind at Continue, before the link", async () => {
    const victim = await world.player();
    const thief = thiefOf(victim);
    await codeFor(victim);
    expect(thief.session()).toBeNull();
    expect(victim.session()).not.toBeNull();
  });

  test("is one for each proof, whatever happens to it", async () => {
    const browser = await world.player();
    const token = await tokenFor(browser);
    const reply = await userinfo(token);
    const first = Info.parse(await reply.json());
    await report(first.sub);
    world.clock += 1;
    await removeMember();
    const again = await userinfo(token);
    expect(again.status).toBe(401);
    const sub = world.store.forumLinks.subjectOf(
      browser.session()?.accountId ?? "",
      world.clock,
    );
    const second = await report(sub);
    expect(await second.json()).toEqual({ error: "not-proven" });
  });

  test("keeps a proof that is ready when Start is pressed again", async () => {
    const browser = await world.player();
    const old = await questionIn(await open(browser));
    await prove(browser);
    const again = await post(browser, "/oauth/authorize/prove", old, ORIGIN);
    expect(again.status).toBe(303);
    const address = again.headers.get("Location") ?? "";
    expect(address).toMatch(/^\/oauth\/authorize\?/u);
    const page = await browser.send(address);
    expect(await page.text()).toContain("Continue to The Storm Forum?");
    // So does an old tab from before a new sign-in.
    const stale = await post(
      browser,
      "/oauth/authorize/prove",
      { ...old, shown: "x" },
      ORIGIN,
    );
    expect(stale.status).toBe(303);
  });

  test("is asked once: later trips need no proof", async () => {
    const browser = await world.player();
    const { sub } = await infoOf(browser);
    await report(sub);
    world.clock += 1;
    const later = await world.player();
    const page = await open(later);
    expect(await page.text()).toContain("Continue to The Storm Forum?");
    const info = await infoOf(later);
    expect(info.forum_user_id).toBe(MEMBER);
  });

  test("is asked for again after the forum user left", async () => {
    const browser = await world.player();
    const { sub } = await infoOf(browser);
    await report(sub);
    world.clock += 1;
    await browser.rpc().forum.startUnlink.mutate();
    await browser.go(world.link("/connect"));
    await browser.confirmChange();
    const page = await open(browser);
    expect(await page.text()).toContain(
      "Show that this Storm account is yours",
    );
  });

  test("cannot be started from another site", async () => {
    const browser = await world.player();
    const fields = await questionIn(await open(browser));
    const answer = await post(
      browser,
      "/oauth/authorize/prove",
      fields,
      FORUM_ORIGIN,
    );
    expect(answer.status).toBe(403);
    expect(answer.headers.getSetCookie()).toEqual([]);
  });
});

describe("the code", () => {
  test("becomes a token once, and a second try ends that token", async () => {
    const browser = await world.player();
    const code = await codeFor(browser);
    const first = await exchange(code);
    expect(first.headers.get("Cache-Control")).toBe("no-store");
    const reply = z
      .strictObject({
        access_token: z.string().regex(SUBJECT),
        token_type: z.literal("Bearer"),
        expires_in: z.literal(60),
      })
      .parse(await first.json());
    const before = await userinfo(reply.access_token);
    expect(before.status).toBe(200);
    const second = await exchange(code);
    expect(second.status).toBe(400);
    expect(await second.json()).toEqual({ error: "invalid_grant" });
    const after = await userinfo(reply.access_token);
    expect(after.status).toBe(401);
  });

  test("is one for each account, so nobody can push out the others", async () => {
    const waiting = await codeFor(await world.player());
    const browser = await world.player(OTHER_PLAYER);
    const { sub } = await infoOf(browser);
    await report(sub);
    const fields = await questionIn(await open(browser));
    const codes: string[] = [];
    for (let sent = 0; sent < 1001; sent += 1) {
      const answer = await post(browser, "/oauth/authorize", fields, ORIGIN);
      const back = new URL(answer.headers.get("Location") ?? "");
      codes.push(back.searchParams.get("code") ?? "");
    }
    const answer = await exchange(waiting);
    expect(answer.status).toBe(200);
    const replaced = await exchange(codes.at(-2) ?? "");
    expect(replaced.status).toBe(400);
    const token = await redeem(codes.at(-1) ?? "");
    await post(browser, "/oauth/authorize", fields, ORIGIN);
    const ended = await userinfo(token);
    expect(ended.status).toBe(401);
  });

  test("is not used up by someone without the secret", async () => {
    const code = await codeFor(await world.player());
    for (const changes of [
      { client_secret: "wrong" },
      { client_secret: undefined },
      { client_id: "other" },
    ]) {
      const refused = await exchange(code, changes);
      expect(refused.status).toBe(401);
      expect(await refused.json()).toEqual({ error: "invalid_client" });
    }
    const answer = await exchange(code);
    expect(answer.status).toBe(200);
  });

  test.each<[string, Fields]>([
    ["another address", { redirect_uri: FORUM_ORIGIN }],
    ["another grant type", { grant_type: "refresh_token" }],
    ["a verifier nobody announced", { code_verifier: "v".repeat(43) }],
    ["a made-up code", { code: "c".repeat(43) }],
  ])("is refused with %s", async (_name, changes) => {
    const code = await codeFor(await world.player());
    const answer = await exchange(code, changes);
    expect(answer.status).toBe(400);
  });

  test("lasts a minute, and so does the token", async () => {
    const browser = await world.player();
    const late = await codeFor(browser);
    world.clock += 60;
    const answer = await exchange(late);
    expect(answer.status).toBe(400);
    const token = await tokenFor(browser);
    world.clock += 59;
    const before = await userinfo(token);
    expect(before.status).toBe(200);
    world.clock += 1;
    const after = await userinfo(token);
    expect(after.status).toBe(401);
  });

  test("needs the verifier of its challenge", async () => {
    const verifier = "v".repeat(43);
    const challenge = {
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
    };
    const browser = await world.player();
    for (const [given, status] of [
      [undefined, 400],
      ["w".repeat(43), 400],
      [verifier, 200],
    ] as const) {
      const code = await codeFor(browser, challenge);
      const answer = await exchange(code, { code_verifier: given });
      expect(answer.status).toBe(status);
    }
  });

  test("and the token die with the session", async () => {
    const browser = await world.player();
    const token = await tokenFor(browser);
    await browser.rpc().connections.signOutEverywhere.mutate();
    const old = await userinfo(token);
    expect(old.status).toBe(401);
    world.clock += 1;
    const again = await world.player();
    const code = await codeFor(again);
    await again.rpc().connections.signOutEverywhere.mutate();
    const fresh = await userinfo(await redeem(code));
    expect(fresh.status).toBe(401);
  });
});

describe("what the forum learns", () => {
  test("is a random ID, the player's name and the forum user", async () => {
    const browser = await world.player();
    const first = await infoOf(browser);
    expect(first).toEqual({
      sub: expect.stringMatching(SUBJECT),
      username: null,
      forum_user_id: null,
    });
    expect(first.sub).not.toBe(browser.session()?.accountId);
    world.store.replaceSnapshot(PLAYER, {
      version: 1,
      playerName: "MadeUpAlex",
      settings: {},
    });
    await report(first.sub);
    expect(await infoOf(browser)).toEqual({
      sub: first.sub,
      username: "MadeUpAlex",
      forum_user_id: MEMBER,
    });
    const other = await infoOf(await world.player(OTHER_PLAYER));
    expect(other.sub).not.toBe(first.sub);
  });

  test("never includes a Discord name", async () => {
    const info = await infoOf(await world.discordUser());
    expect(info.username).toBeNull();
  });

  test.each(["", "Basic x", `Bearer ${"t".repeat(43)}`])(
    "is nothing for the token %j",
    async (authorization) => {
      const response = await server().send("/oauth/userinfo", {
        headers: { authorization },
      });
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "invalid_token" });
    },
  );
});

describe("the ID after the forum user left", () => {
  test("no longer signs the old member in, after an unlink", async () => {
    const { browser, known, sub } = await connected();
    await browser.rpc().forum.startUnlink.mutate();
    await browser.go(world.link("/connect"));
    expect(await browser.confirmChange()).toBe("unlinked");
    const info = await infoOf(browser);
    expect(info.forum_user_id).toBeNull();
    expect(info.sub).not.toBe(sub);
    expect(forumSignsIn(known, info)).toBe("a new member");
    const stale = await report(sub);
    expect(stale.status).toBe(409);
  });

  test("nor after a removal without a session", async () => {
    const { browser, known } = await connected();
    await removeMember();
    expect(forumSignsIn(known, await infoOf(browser))).toBe("a new member");
  });

  test("and changes on a merge, for both accounts", async () => {
    const { browser, sub } = await connected();
    const discord = await world.discordUser();
    const absorbed = await infoOf(discord);
    await browser.rpc().connections.startLink.mutate({ kind: "discord" });
    await browser.go(world.link("/connect"));
    await browser.go(await browser.startProof());
    expect(await browser.confirmChange()).toBe("merged");
    const info = await infoOf(browser);
    expect([sub, absorbed.sub]).not.toContain(info.sub);
    expect(info.forum_user_id).toBe(MEMBER);
    for (const old of [sub, absorbed.sub]) {
      const stale = await report(old);
      expect(stale.status).toBe(409);
    }
  });

  test("but stays when a forum user is first connected here", async () => {
    const browser = await world.player();
    const { sub } = await infoOf(browser);
    await browser.rpc().forum.startLink.mutate();
    await browser.go(world.link("/connect"));
    await browser.go(await browser.proveForum(MEMBER));
    expect(await browser.confirmChange()).toBe("linked");
    expect(await infoOf(browser)).toMatchObject({
      sub,
      forum_user_id: MEMBER,
    });
  });
});

describe("the forum's report of a link", () => {
  test("links, tells the player, and succeeds again", async () => {
    const browser = await world.player();
    const { sub } = await infoOf(browser);
    const nonce = "0".repeat(32);
    for (const changes of [{ nonce }, { nonce }, {}]) {
      const answer = await report(sub, changes);
      expect(answer.status).toBe(204);
      expect(await answer.text()).toBe("");
    }
    expect(owner()).toBe(browser.session()?.accountId);
    expect(world.store.notices.waiting(undefined)).toMatchObject([
      { playerId: PLAYER, action: "added", kind: "forum" },
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  test("refuses forum passes from before it", async () => {
    const browser = await world.player();
    const { sub } = await infoOf(browser);
    const early = new Browser(world);
    const pass = await early.startForum(MEMBER);
    await report(sub);
    expect(await early.go(pass)).toBe("/settings?login=expired");
  });

  test("never moves, replaces or merges anyone", async () => {
    const browser = await world.player();
    const { sub } = await infoOf(browser);
    const alone = new Browser(world);
    await alone.go(await alone.startForum(MEMBER));
    const held = owner();
    const taken = await report(sub);
    expect(taken.status).toBe(409);
    expect(await taken.json()).toEqual({ error: "other-account" });
    expect(owner()).toBe(held);

    const first = await report(sub, { forum_user_id: 8 });
    expect(first.status).toBe(204);
    const second = await report(sub, { forum_user_id: 9 });
    expect(await second.json()).toEqual({ error: "other-forum-user" });
    const unknown = await report("x".repeat(43), { forum_user_id: 9 });
    expect(await unknown.json()).toEqual({ error: "unknown-subject" });
    // The reason is logged, without anyone's ID.
    expect(warn.mock.calls.flat().join("\n")).not.toMatch(
      new RegExp(`${sub}|${String(MEMBER)}`, "u"),
    );
  });

  test("uses a nonce for one link only", async () => {
    const nonce = "0".repeat(32);
    const first = await infoOf(await world.player());
    await report(first.sub, { nonce });
    const second = await infoOf(await world.player(OTHER_PLAYER));
    const replay = await report(second.sub, { nonce, forum_user_id: 9 });
    expect(await replay.json()).toEqual({ error: "used" });
  });

  test.each<[string, Record<string, unknown>]>([
    ["another issuer", { iss: "https://unrelated.example" }],
    ["another audience", { aud: FORUM_ORIGIN }],
    ["a login pass's purpose", { purpose: "storm-account-login" }],
    ["a user in text", { forum_user_id: String(MEMBER) }],
    ["no user", { forum_user_id: null }],
    ["a claim we do not know", { username: "made_up" }],
    ["an end in the past", { iat: TIME, exp: TIME + 60 }],
    ["a start ahead of us", { iat: TIME + 106, exp: TIME + 160 }],
    ["a life over a minute", { exp: TIME + 200 }],
  ])("is invalid with %s", async (_name, changes) => {
    const { sub } = await infoOf(await world.player());
    world.clock = TIME + 100;
    const answer = await report(sub, changes);
    expect(answer.status).toBe(400);
    expect(owner()).toBeNull();
  });

  test("is invalid with another key, as JSON, or as a login pass", async () => {
    const { sub } = await infoOf(await world.player());
    const forged = await report(sub, {}, "some-other-key-that-is-long-enough!");
    expect(forged.status).toBe(400);
    const missing = await post(server(), "/oauth/forum-link", {});
    expect(missing.status).toBe(400);
    const browser = new Browser(world);
    const pass = await browser.startForum(MEMBER);
    const sent = await post(server(), "/oauth/forum-link", {
      report: pass.slice(pass.indexOf("=") + 1),
    });
    expect(sent.status).toBe(400);
  });

  test("cannot sign anyone in", async () => {
    const browser = new Browser(world);
    const { url } = await browser.rpc().forum.startSignIn.mutate();
    expect(
      await browser.go(
        browser.passFrom(url, MEMBER, {
          purpose: "storm-account-forum-link",
        }),
      ),
    ).toBe("/settings?login=expired");
  });

  test("is limited, but not by reports nobody signed", async () => {
    for (let sent = 0; sent < 40; sent += 1)
      await report("x".repeat(43), {}, "some-other-key-that-is-long-enough!");
    const statuses: number[] = [];
    for (let sent = 0; sent < 31; sent += 1) {
      const answer = await report("x".repeat(43));
      statuses.push(answer.status);
    }
    expect(statuses.slice(0, 30)).toEqual(
      Array.from({ length: 30 }, () => 409),
    );
    expect(statuses[30]).toBe(429);
  });

  test("is limited for each account, so nobody can stop the others", async () => {
    const { sub } = await infoOf(await world.player());
    const busy = await infoOf(await world.player(OTHER_PLAYER));
    await report(sub);
    await report(busy.sub, { forum_user_id: 9 });
    let last = 204;
    for (let sent = 0; sent < 40; sent += 1) {
      const answer = await report(busy.sub, { forum_user_id: 9 });
      last = answer.status;
    }
    expect(last).toBe(429);
    const other = await report(sub);
    expect(other.status).toBe(204);
  });

  test("may not be large", async () => {
    const answer = await post(server(), "/oauth/forum-link", {
      report: "x".repeat(9000),
    });
    expect(answer.status).toBe(413);
  });
});

describe("while it is off", () => {
  test.each<[string, () => void]>([
    ["its flag is off", () => void (world.forumFlag = false)],
    ["connected accounts are off", () => void (world.flag = false)],
    [
      "the pass key is missing",
      () => void (world.app = world.build(CLIENT_SECRET, null)),
    ],
    [
      "the client secret is missing",
      () => void (world.app = world.build(CLIENT_SECRET, PASS_KEY, null)),
    ],
  ])("no route exists when %s", async (_name, turnOff) => {
    const browser = await world.player();
    const code = await codeFor(browser);
    const fields = await questionIn(await open(browser));
    turnOff();
    const answers = [
      await open(browser),
      await post(browser, "/oauth/authorize", fields, ORIGIN),
      await exchange(code),
      await userinfo("t".repeat(43)),
      await report("x".repeat(43)),
    ];
    const unknown = await browser.send("/oauth-nowhere");
    const text = await unknown.text();
    for (const answer of answers) {
      expect(answer.status).toBe(404);
      expect(await answer.text()).toBe(text);
    }
  });
});

test("the forum's link to remove a forum user needs the redesigned page", async () => {
  const browser = new Browser(world);
  const path = "/accounts/forum/remove";
  const before = await browser.send(path);
  expect(before.status).toBe(404);
  world.redesigned = true;
  expect(await browser.go(path)).toBe("/accounts?connect=forum-removal");
  world.forumFlag = false;
  const after = await browser.send(path);
  expect(after.status).toBe(404);
});
