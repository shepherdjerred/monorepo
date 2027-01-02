import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { z } from "zod";
import { ATTEMPT_COOKIE } from "./attempts.ts";
import { LOGIN_TTL_SECONDS, SESSION_COOKIE } from "#account/server/auth.ts";
import type { AccountStore } from "#account/server/store.ts";
import {
  Browser,
  CLIENT_SECRET,
  DISCORD_ID,
  FORUM_ORIGIN,
  ORIGIN,
  PLAYER,
  TIME,
  World,
  signedByForum,
} from "#account/server/test-world.ts";

const MEMBER = 7_654_321;
const EXPIRED = "/settings?login=expired";
const CONFIRM = "/settings?connect=confirm";
const NOT_ENOUGH = "/settings?connect=forum";
const OTHER_PLAYER = "22222222-2222-4222-8222-222222222222";

let world: World;
let store: AccountStore;

beforeEach(() => {
  world = new World();
  ({ store } = world);
  world.clock = TIME + 100;
});
afterEach(() => store.close());

async function forumUser(id = MEMBER): Promise<Browser> {
  const browser = new Browser(world);
  expect(await browser.go(await browser.startForum(id))).toBe("/settings");
  world.clock += 1;
  return browser;
}

async function confirm(browser: Browser) {
  const view = await browser.rpc().connections.pending.query();
  if (view?.preview == null) throw new Error(JSON.stringify(view));
  const result = await browser
    .rpc()
    .connections.confirm.mutate({ previewId: view.preview.id });
  world.clock += 1;
  return result.status;
}

function kindsOf(browser: Browser): string[] {
  const session = browser.session();
  if (session === null) throw new Error("Expected a live session");
  return store.accounts.identities(session.accountId).map(({ kind }) => kind);
}

/** A player who connected their forum user. */
async function linked(): Promise<Browser> {
  const browser = await world.player();
  await browser.rpc().forum.startLink.mutate();
  expect(await browser.go(world.link("/connect"))).toBe(CONFIRM);
  expect(await browser.go(await browser.proveForum(MEMBER))).toBe(CONFIRM);
  expect(await confirm(browser)).toBe("linked");
  return browser;
}

describe("signing in with the forum", () => {
  test("starts at the forum's pass route, with the state in a cookie", async () => {
    const response = await world.app.request("/api/trpc/forum.startSignIn", {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: "{}",
    });
    const body = await response.text();
    const url = /https:[^"]+/u.exec(body)?.[0] ?? "";
    expect(url).toMatch(
      /^https:\/\/forum\.example\.com\/storm-account-pass\/\?state=[\w-]{43}$/u,
    );
    const [cookie = ""] = response.headers.getSetCookie();
    expect(cookie).toMatch(
      /^__Host-storm-attempt=.*Max-Age=600; Path=\/; HttpOnly; Secure; SameSite=Lax$/u,
    );
  });

  test.each(["https://unrelated.example", FORUM_ORIGIN, "null"])(
    "cannot be started from %s",
    async (origin) => {
      const browser = new Browser(world);
      await expect(
        browser.rpc(origin).forum.startSignIn.mutate(),
      ).rejects.toThrow();
      expect(browser.cookies.size).toBe(0);
    },
  );

  test("starts a session of 12 hours, and finds the same account again", async () => {
    const browser = new Browser(world);
    const response = await browser.send(await browser.startForum(MEMBER));
    expect(response.headers.get("Location")).toBe("/settings");
    expect(response.headers.getSetCookie().join("\n")).toMatch(
      /__Host-storm-account=[\w-]{43}; Max-Age=43200;/u,
    );
    const session = browser.session();
    expect(session?.source).toEqual({
      kind: "forum",
      subject: String(MEMBER),
    });
    expect((session?.expiresAt ?? 0) - world.clock).toBe(12 * 60 * 60);
    const again = await forumUser();
    expect(again.session()?.accountId).toBe(session?.accountId);
  });

  test("never links: it moves a signed-in browser to the forum user's account", async () => {
    const browser = await world.player();
    const old = browser.cookies.get(SESSION_COOKIE);
    await browser.go(await browser.startForum(MEMBER));
    expect(kindsOf(browser)).toEqual(["forum"]);
    expect(store.session(old, world.clock)).toBeNull();
    expect(kindsOf(await world.player())).toEqual(["minecraft"]);
  });

  test("accepts a clock up to five seconds ahead", async () => {
    const at = (seconds: number) => ({
      iat: world.clock + seconds,
      exp: world.clock + seconds + 60,
    });
    const near = new Browser(world);
    expect(await near.go(await near.startForum(MEMBER, at(5)))).toBe(
      "/settings",
    );
    const far = new Browser(world);
    expect(await far.go(await far.startForum(MEMBER, at(6)))).toBe(EXPIRED);
  });
});

describe("a pass that is refused", () => {
  const state = "s".repeat(43);
  test.each<[string, Record<string, unknown>]>([
    ["another issuer", { iss: "https://unrelated.example" }],
    ["another audience", { aud: FORUM_ORIGIN }],
    ["another purpose", { purpose: "storm-account-forum-link" }],
    ["no purpose", { purpose: undefined }],
    ["another state", { state }],
    ["no state", { state: undefined }],
    ["a short nonce", { nonce: "abc" }],
    ["user 0", { sub: 0 }],
    ["a user in text", { sub: String(MEMBER) }],
    ["a claim we do not know", { extra: true }],
    ["an end in the past", { iat: TIME, exp: TIME + 60 }],
    ["a life over a minute", { exp: TIME + 100 + 61 }],
  ])("%s writes nothing and leaves the trip open", async (_name, changes) => {
    const browser = new Browser(world);
    const { url } = await browser.rpc().forum.startSignIn.mutate();
    expect(await browser.go(browser.passFrom(url, MEMBER, changes))).toBe(
      EXPIRED,
    );
    expect(browser.session()).toBeNull();
    expect(browser.cookies.has(ATTEMPT_COOKIE)).toBe(true);
    expect(await browser.go(browser.passFrom(url, MEMBER))).toBe("/settings");
  });

  test("one signed with another key, altered, or missing", async () => {
    const browser = new Browser(world);
    const good = await browser.startForum(MEMBER);
    const [payload = "", signature = ""] = good
      .slice(good.indexOf("=") + 1)
      .split(".");
    const claims = z
      .looseObject({ sub: z.int() })
      .parse(JSON.parse(Buffer.from(payload, "base64url").toString()));
    const other = Buffer.from(JSON.stringify({ ...claims, sub: 1 })).toString(
      "base64url",
    );
    for (const pass of [
      signedByForum(claims, "some-other-key-that-is-long-enough!"),
      `${other}.${signature}`,
      payload,
      "",
    ])
      expect(await browser.go(`/login/forum/callback?pass=${pass}`)).toBe(
        EXPIRED,
      );
    expect(await browser.go("/login/forum/callback")).toBe(EXPIRED);
    expect(await browser.go(good)).toBe("/settings");
  });

  test("one from a trip of another browser", async () => {
    const attacker = new Browser(world);
    const pass = await attacker.startForum(MEMBER);
    const victim = new Browser(world);
    expect(await victim.go(pass)).toBe(EXPIRED);
    await victim.startForum(MEMBER);
    expect(await victim.go(pass)).toBe(EXPIRED);
    expect(victim.session()).toBeNull();
    expect(await attacker.go(pass)).toBe("/settings");
  });

  test("one used before, even beside its first use", async () => {
    const browser = new Browser(world);
    const pass = await browser.startForum(MEMBER);
    const twin = browser.copy();
    const late = browser.copy();
    const places = await Promise.all([browser.go(pass), twin.go(pass)]);
    expect(new Set(places)).toEqual(new Set(["/settings", EXPIRED]));
    expect(await late.go(pass)).toBe(EXPIRED);
  });

  test("a second pass for a state already used, and a nonce used in another trip", async () => {
    const nonce = "0".repeat(32);
    const browser = new Browser(world);
    const { url } = await browser.rpc().forum.startSignIn.mutate();
    const twin = browser.copy();
    await browser.go(browser.passFrom(url, MEMBER, { nonce }));
    expect(await twin.go(twin.passFrom(url, MEMBER))).toBe(EXPIRED);
    const other = new Browser(world);
    expect(await other.go(await other.startForum(MEMBER, { nonce }))).toBe(
      EXPIRED,
    );
  });

  test("one for a trip that ran out", async () => {
    const browser = new Browser(world);
    const { url } = await browser.rpc().forum.startSignIn.mutate();
    world.clock += LOGIN_TTL_SECONDS;
    expect(await browser.go(browser.passFrom(url, MEMBER))).toBe(EXPIRED);
  });

  test("one from before the forum user was banned", async () => {
    const browser = new Browser(world);
    const pass = await browser.startForum(MEMBER);
    store.accounts.endSessionsFrom(
      { kind: "forum", subject: String(MEMBER) },
      {
        issuedThrough: world.clock,
        startedBefore: world.clock + 1,
        endsRemovals: true,
      },
      world.clock,
    );
    expect(await browser.go(pass)).toBe(EXPIRED);
    expect(browser.session()).toBeNull();
  });

  test.each(["image", "iframe", "empty"])(
    "one that a page loads as %s, and it still works after",
    async (destination) => {
      const browser = new Browser(world);
      const pass = await browser.startForum(MEMBER);
      const response = await browser.send(pass, {
        headers: { "sec-fetch-dest": destination },
      });
      expect(response.status).toBe(403);
      expect(await browser.go(pass)).toBe("/settings");
    },
  );
});

test("a trip to one place cannot end at the other", async () => {
  const browser = new Browser(world);
  const forum = await browser.rpc().forum.startSignIn.mutate();
  expect(await browser.go(browser.back(forum.url))).toBe(EXPIRED);
  const discord = await browser.rpc().startDiscordSignIn.mutate();
  expect(await browser.go(browser.passFrom(discord.url, MEMBER))).toBe(EXPIRED);
  expect(browser.session()).toBeNull();
  expect(world.sent).toEqual([]);
});

describe("connecting a forum user", () => {
  test("needs both proofs and a confirmation, and tells the player", async () => {
    const browser = await world.player();
    expect(await browser.rpc().forum.startLink.mutate()).toEqual({
      status: "started",
    });
    await browser.go(await browser.proveForum(MEMBER));
    expect(await browser.rpc().connections.pending.query()).toMatchObject({
      kind: "forum",
      needs: ["own"],
      preview: null,
    });
    // Proving never signs in.
    expect(browser.session()?.source.kind).toBe("minecraft");
    await browser.go(world.link("/connect"));
    expect(kindsOf(browser)).toEqual(["minecraft"]);
    expect(await confirm(browser)).toBe("linked");
    expect(kindsOf(browser)).toEqual(["forum", "minecraft"]);
    expect(store.notices.waiting(undefined)).toMatchObject([
      { playerId: PLAYER, action: "added", kind: "forum" },
    ]);
    const later = await forumUser();
    expect(later.session()?.accountId).toBe(browser.session()?.accountId);
  });

  test("needs a change that this browser started", async () => {
    const browser = await world.player();
    await expect(browser.proveForum(MEMBER)).rejects.toThrow("Start again");
    await browser.rpc().forum.startLink.mutate();
    const first = await browser.proveForum(MEMBER);
    await browser.rpc().forum.startLink.mutate();
    expect(await browser.go(first)).toBe("/settings?connect=start");
  });

  test("uses a trip's state up with its first proof", async () => {
    const browser = await world.player();
    await browser.rpc().forum.startLink.mutate();
    const { url } = await browser.rpc().forum.prove.mutate();
    const twin = browser.copy();
    expect(await browser.go(browser.passFrom(url, MEMBER))).toBe(CONFIRM);
    expect(await twin.go(twin.passFrom(url, MEMBER))).toBe(EXPIRED);
  });

  test("merges the account the forum user had alone", async () => {
    const alone = await forumUser();
    const browser = await world.player();
    await browser.rpc().forum.startLink.mutate();
    await browser.go(world.link("/connect"));
    await browser.go(await browser.proveForum(MEMBER));
    expect(await confirm(browser)).toBe("merged");
    expect(kindsOf(browser)).toEqual(["forum", "minecraft"]);
    expect(alone.session()).toBeNull();
  });

  test("lets a new member with only the forum add their player", async () => {
    const browser = await forumUser();
    await browser.rpc().connections.startLink.mutate({ kind: "minecraft" });
    expect(await browser.go(await browser.proveForum(MEMBER))).toBe(CONFIRM);
    await browser.go(world.link("/connect"));
    expect(await confirm(browser)).toBe("linked");
    // It still ends when the forum session it replaced would have.
    expect(browser.session()?.source.kind).toBe("forum");
    expect((browser.session()?.expiresAt ?? 0) - world.clock).toBeLessThan(
      12 * 60 * 60,
    );
  });
});

describe("someone with only the forum user of a player's account", () => {
  test.each(["minecraft", "discord"] as const)(
    "cannot remove %s, nor add what could",
    async (kind) => {
      const owner = await linked();
      if (kind === "discord") {
        await owner.rpc().connections.startLink.mutate({ kind });
        await owner.go(world.link("/connect"));
        await owner.go(await owner.startProof());
        expect(await confirm(owner)).toBe("linked");
      }
      const thief = await forumUser();
      const { connections } = thief.rpc();
      const before = kindsOf(thief);
      await connections.startUnlink.mutate({ kind });
      expect(await thief.go(await thief.proveForum(MEMBER))).toBe(NOT_ENOUGH);
      expect(await connections.pending.query()).toMatchObject({
        needs: ["own"],
        preview: null,
      });
      // The real owner can still finish what the refused proof was for.
      expect(await thief.go(world.link("/connect"))).toBe(CONFIRM);
      await connections.cancel.mutate();
      expect(kindsOf(thief)).toEqual(before);
    },
  );

  test("cannot add a Discord user of their own", async () => {
    await linked();
    const thief = await forumUser();
    await thief.rpc().connections.startLink.mutate({ kind: "discord" });
    await thief.go(await thief.startProof());
    expect(await thief.go(await thief.proveForum(MEMBER))).toBe(NOT_ENOUGH);
    expect(kindsOf(thief)).toEqual(["forum", "minecraft"]);
  });

  test("cannot pull the account into their own", async () => {
    await linked();
    const thief = await world.discordUser();
    await thief.rpc().forum.startLink.mutate();
    await thief.go(await thief.startProof());
    expect(await thief.go(await thief.proveForum(MEMBER))).toBe(NOT_ENOUGH);
    expect(kindsOf(thief)).toEqual(["discord"]);
  });

  test("nor if the account gained a player after they proved it", async () => {
    const thief = await world.discordUser();
    await thief.rpc().forum.startLink.mutate();
    await thief.go(await thief.startProof());
    expect(await thief.go(await thief.proveForum(MEMBER))).toBe(CONFIRM);
    const view = await thief.rpc().connections.pending.query();
    await forumUser();
    world.clock += 1;
    const owner = await forumUser();
    await owner.rpc().connections.startLink.mutate({ kind: "minecraft" });
    await owner.go(await owner.proveForum(MEMBER));
    await owner.go(world.link("/connect"));
    expect(await confirm(owner)).toBe("linked");
    expect(
      await thief
        .rpc()
        .connections.confirm.mutate({ previewId: view?.preview?.id ?? "" }),
    ).toMatchObject({ status: "changed" });
    expect(kindsOf(owner)).toEqual(["forum", "minecraft"]);
  });

  test("can remove the forum user itself", async () => {
    await linked();
    const browser = await forumUser();
    await browser.rpc().forum.startUnlink.mutate();
    expect(await browser.go(await browser.proveForum(MEMBER))).toBe(CONFIRM);
    expect(await confirm(browser)).toBe("unlinked");
    expect(browser.session()).toBeNull();
    expect(kindsOf(await world.player())).toEqual(["minecraft"]);
  });

  test("signs out only browsers that used the forum", async () => {
    await linked();
    const game = await world.player();
    const other = await forumUser();
    const thief = await forumUser();
    expect(
      await thief.rpc().connections.signOutEverywhere.mutate(),
    ).toMatchObject({ status: "only-forum" });
    expect(other.session()).toBeNull();
    expect(thief.session()).toBeNull();
    expect(game.session()).not.toBeNull();
  });
});

const forum = () => ({
  nonce: crypto.randomUUID(),
  identity: { kind: "forum", subject: String(MEMBER) } as const,
  issuedAt: world.clock,
  expiresAt: world.clock + 60,
});

describe("the store refuses a forum proof that is not enough", () => {
  test("whatever the routes let through", async () => {
    await linked();
    const thief = await forumUser();
    const mine = await world.player(OTHER_PLAYER);
    const [theirs, own] = [thief, mine].map(
      (browser) => browser.cookies.get(SESSION_COOKIE) ?? "",
    );
    const discord = {
      ...forum(),
      identity: { kind: "discord", subject: DISCORD_ID } as const,
    };
    const game = {
      ...forum(),
      identity: { kind: "minecraft", subject: OTHER_PLAYER } as const,
    };
    const signInKinds = new Set(["minecraft", "forum"] as const);
    const { accounts } = store;
    const now = world.clock;
    expect([
      accounts.link(theirs ?? "", { own: forum(), added: discord }, now).status,
      accounts.merge(theirs ?? "", { own: forum(), other: game }, now).status,
      accounts.unlink(
        theirs ?? "",
        forum(),
        { kind: "minecraft", signInKinds },
        now,
      ).status,
      accounts.merge(own ?? "", { own: game, other: forum() }, now).status,
    ]).toEqual([
      "confirmation-refused",
      "confirmation-refused",
      "confirmation-refused",
      "proof-refused",
    ]);
  });
});

describe("while it is off", () => {
  const cases: [string, () => void][] = [
    ["its flag is off", () => void (world.forumFlag = false)],
    ["connected accounts are off", () => void (world.flag = false)],
    [
      "the key is missing",
      () => void (world.app = world.build(CLIENT_SECRET, null)),
    ],
  ];
  test.each(cases)("nothing of it exists when %s", async (_name, turnOff) => {
    const browser = new Browser(world);
    const pass = await browser.startForum(MEMBER);
    turnOff();
    const unknown = await browser.send("/login/nowhere/callback");
    for (const path of [pass, "/login/forum/callback"]) {
      const response = await browser.send(path);
      expect(response.status).toBe(404);
      expect(await response.text()).toBe(await unknown.clone().text());
    }
    for (const name of ["startSignIn", "startLink", "startUnlink", "prove"]) {
      const response = await browser.send(`/api/trpc/forum.${name}`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: "{}",
      });
      expect(response.status).toBe(404);
      expect(await response.text()).toContain("No procedure found");
    }
  });

  test.each(cases)(
    "its sessions are refused when %s",
    async (_name, turnOff) => {
      const browser = await linked();
      const member = await forumUser();
      expect(await member.rpc().session.query()).not.toBeNull();
      turnOff();
      expect(await member.rpc().session.query()).toBeNull();
      if (world.flag)
        expect(await member.rpc().connections.list.query()).toMatchObject({
          signedIn: false,
        });
      expect(await browser.rpc().session.query()).not.toBeNull();
    },
  );

  test("a proof given before no longer counts", async () => {
    const browser = await world.player();
    await browser.rpc().forum.startLink.mutate();
    await browser.go(world.link("/connect"));
    await browser.go(await browser.proveForum(MEMBER));
    world.forumFlag = false;
    expect(await confirm(browser)).toBe("changed");
    expect(kindsOf(browser)).toEqual(["minecraft"]);
  });

  test("it does not count as another way to sign in", async () => {
    const browser = await linked();
    world.forumFlag = false;
    expect(
      await browser.rpc().connections.startUnlink.mutate({ kind: "minecraft" }),
    ).toEqual({ status: "last-sign-in" });
  });
});
