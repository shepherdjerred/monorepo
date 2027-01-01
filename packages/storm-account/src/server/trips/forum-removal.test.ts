import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ATTEMPT_COOKIE } from "./attempts.ts";
import { REMOVAL_COOKIE } from "./forum-removal.ts";
import { LOGIN_TTL_SECONDS } from "#account/server/auth.ts";
import {
  Browser,
  DISCORD_ID,
  ORIGIN,
  PLAYER,
  TIME,
  World,
} from "#account/server/test-world.ts";

const MEMBER = 7_654_321;
const IDENTITY = { kind: "forum", subject: String(MEMBER) } as const;
const LOOK = "/settings?connect=forum-removal";

let world: World;
beforeEach(() => {
  world = new World();
  world.clock = TIME + 100;
});
afterEach(() => world.store.close());

async function forumUser(): Promise<Browser> {
  const browser = new Browser(world);
  await browser.go(await browser.startForum(MEMBER));
  world.clock += 1;
  return browser;
}

async function confirmChange(browser: Browser) {
  const { connections } = browser.rpc();
  const view = await connections.pending.query();
  const { status } = await connections.confirm.mutate({
    previewId: view?.preview?.id ?? "",
  });
  world.clock += 1;
  return status;
}

/** Someone with a stolen forum login adds their own Discord to the account. */
async function steal(): Promise<Browser> {
  await forumUser();
  const thief = await forumUser();
  await thief.rpc().connections.startLink.mutate({ kind: "discord" });
  await thief.go(await thief.proveForum(MEMBER));
  await thief.go(await thief.startProof());
  expect(await confirmChange(thief)).toBe("linked");
  return thief;
}

/** A player who connected their forum user. */
async function linkedPlayer(): Promise<Browser> {
  const browser = await world.player();
  await browser.rpc().forum.startLink.mutate();
  await browser.go(world.link("/connect"));
  await browser.go(await browser.proveForum(MEMBER));
  expect(await confirmChange(browser)).toBe("linked");
  return browser;
}

/** Comes back from the forum with a pass that only removes. */
async function bringPass(browser: Browser, changes = {}) {
  const { url } = await browser.rpc().forum.startRemoval.mutate();
  return browser.go(browser.passFrom(url, MEMBER, changes));
}

async function remove(browser: Browser) {
  const view = await browser.rpc().forum.removal.query();
  const { status } = await browser
    .rpc()
    .forum.confirmRemoval.mutate({ id: view?.id ?? "" });
  return status;
}

const owner = () => world.store.accounts.ownerOf(IDENTITY);

/** Runs the clock, and the thief signs everyone out every `every` seconds. */
async function wait(seconds: number, every: number) {
  for (let second = 0; second < seconds; second += 1) {
    world.clock += 1;
    if (world.clock % every !== 0) continue;
    const thief = new Browser(world);
    // A sign-in begun in the second of the last sign-out would be refused.
    await thief.go(await thief.startSignIn());
    const { status } = await thief.rpc().connections.signOutEverywhere.mutate();
    expect(status).toBe("everywhere");
  }
}

/** What the page calls a forum user with this name, or null if it is refused. */
async function shown(username: unknown) {
  const browser = new Browser(world);
  if ((await bringPass(browser, { username })) !== LOOK) return null;
  const view = await browser.rpc().forum.removal.query();
  return view?.username;
}

describe("an owner whose account a stranger's Discord joined", () => {
  test.each([5, 10, 15])(
    "gets the forum user out while signed out every %i seconds, 20 of 20 times",
    async (every) => {
      let interrupted = 0;
      for (let attempt = 0; attempt < 20; attempt += 1) {
        world.store.close();
        world = new World();
        world.clock = TIME + 100 + attempt;
        await steal();

        // With a session, the sign-outs stop them: this is the attack.
        const signedIn = await forumUser();
        await signedIn.rpc().forum.startUnlink.mutate();
        const proof = await signedIn.proveForum(MEMBER);
        await wait(8, every);
        await signedIn.go(proof);
        await wait(12, every);
        if ((await signedIn.rpc().connections.pending.query()) === null)
          interrupted += 1;

        const browser = new Browser(world);
        const { url } = await browser.rpc().forum.startRemoval.mutate();
        await wait(8, every);
        expect(await browser.go(browser.passFrom(url, MEMBER))).toBe(LOOK);
        await wait(12, every);
        expect(await remove(browser)).toBe("removed");
        expect(owner()).toBeNull();
      }
      expect(interrupted).toBe(20);
    },
    30_000,
  );

  test("gets it out while the stranger changes the account", async () => {
    const thief = await steal();
    const browser = new Browser(world);
    expect(await bringPass(browser)).toBe(LOOK);
    world.clock += 1;
    await thief.rpc().connections.startLink.mutate({ kind: "minecraft" });
    await thief.go(await thief.startProof());
    await thief.go(world.link("/connect"));
    expect(await confirmChange(thief)).toBe("linked");
    expect(await remove(browser)).toBe("removed");
  });

  test("starts afresh, and the stranger keeps only what was theirs", async () => {
    const thief = await steal();
    const stolen = await forumUser();
    const old = owner();
    const browser = new Browser(world);
    await bringPass(browser);
    expect(await remove(browser)).toBe("removed");
    expect(browser.cookies.has(REMOVAL_COOKIE)).toBe(false);
    expect(stolen.session()).toBeNull();
    expect(thief.session()).toBeNull();
    world.clock += 1;
    const fresh = await forumUser();
    expect(fresh.session()?.accountId).not.toBe(old);
    expect(world.store.accounts.identities(old ?? "")).toEqual([
      { kind: "discord", subject: DISCORD_ID },
    ]);
  });
});

describe("taking a forum user off an account", () => {
  test("shows only its name, and changes nothing until confirmed", async () => {
    const player = await linkedPlayer();
    const before = player.session()?.accountId;
    const browser = new Browser(world);
    expect(await bringPass(browser)).toBe(LOOK);
    expect(await browser.rpc().forum.removal.query()).toEqual({
      id: expect.any(String),
      username: "made_up_member",
      userNumber: String(MEMBER),
      expiresAt: world.clock + LOGIN_TTL_SECONDS,
      outcome: "remove",
    });
    expect(browser.session()).toBeNull();
    expect(owner()).toBe(before);
    expect(await remove(browser)).toBe("removed");
    // The player stays signed in, and the game tells them.
    expect(player.session()?.accountId).toBe(before);
    expect(world.store.notices.waiting(undefined)).toMatchObject([
      { action: "added" },
      { playerId: PLAYER, action: "removed", kind: "forum" },
    ]);
  });

  test("works once, in the browser that asked, for what it showed", async () => {
    await linkedPlayer();
    const browser = new Browser(world);
    await bringPass(browser);
    const twin = browser.copy();
    expect(await remove(new Browser(world))).toBe("nothing-pending");
    expect(
      await browser.rpc().forum.confirmRemoval.mutate({ id: "another" }),
    ).toEqual({ status: "changed" });
    expect(await remove(browser)).toBe("removed");
    expect(await remove(twin)).toBe("nothing-pending");
  });

  test("refuses a sign-in begun before it", async () => {
    await linkedPlayer();
    const thief = new Browser(world);
    const pass = await thief.startForum(MEMBER);
    const browser = new Browser(world);
    await bringPass(browser);
    expect(await remove(browser)).toBe("removed");
    expect(await thief.go(pass)).toBe("/settings?login=expired");
    expect(owner()).toBeNull();
  });

  test.each(["removal", "change"])(
    "ends older removal proofs after a %s, so none works on the next account",
    async (way) => {
      const player = await linkedPlayer();
      const thief = new Browser(world);
      await bringPass(thief);
      world.clock += 1;
      if (way === "removal") {
        const browser = new Browser(world);
        await bringPass(browser);
        expect(await remove(browser)).toBe("removed");
      } else {
        await player.rpc().forum.startUnlink.mutate();
        await player.go(world.link("/connect"));
        expect(await confirmChange(player)).toBe("unlinked");
      }
      // The owner changes their forum password, then connects it elsewhere.
      world.clock += 1;
      const other = await world.player("22222222-2222-4222-8222-222222222222");
      await other.rpc().forum.startLink.mutate();
      await other.go(
        world.link("/connect", "22222222-2222-4222-8222-222222222222"),
      );
      await other.go(await other.proveForum(MEMBER));
      expect(await confirmChange(other)).toBe("linked");
      const connected = owner();
      expect(connected).not.toBeNull();
      expect(await thief.rpc().forum.removal.query()).toBeNull();
      expect(await remove(thief)).toBe("nothing-pending");
      expect(owner()).toBe(connected);
    },
  );

  test("refuses an altered cookie, and one that ran out", async () => {
    await linkedPlayer();
    const browser = new Browser(world);
    await bringPass(browser);
    const cookie = browser.cookies.get(REMOVAL_COOKIE) ?? "";
    browser.cookies.set(REMOVAL_COOKIE, `x${cookie}`);
    expect(await remove(browser)).toBe("nothing-pending");
    browser.cookies.set(REMOVAL_COOKIE, cookie);
    world.clock += LOGIN_TTL_SECONDS;
    expect(await remove(browser)).toBe("nothing-pending");
    expect(owner()).not.toBeNull();
  });

  test("keeps the only way to sign in, and says when there is nothing", async () => {
    const browser = new Browser(world);
    await bringPass(browser);
    expect(await browser.rpc().forum.removal.query()).toMatchObject({
      outcome: "not-connected",
    });
    expect(await remove(browser)).toBe("changed");
    await forumUser();
    expect(await browser.rpc().forum.removal.query()).toMatchObject({
      outcome: "only-sign-in",
    });
    expect(await remove(browser)).toBe("changed");
    expect(owner()).not.toBeNull();
  });

  test("is refused to a pass from before a ban on the forum", async () => {
    await linkedPlayer();
    const browser = new Browser(world);
    await bringPass(browser);
    world.store.accounts.endSessionsFrom(IDENTITY, {
      issuedThrough: world.clock,
      now: world.clock,
    });
    expect(await remove(browser)).toBe("nothing-pending");
  });

  test("can be cancelled", async () => {
    await linkedPlayer();
    const browser = new Browser(world);
    await bringPass(browser);
    await browser.rpc().forum.cancelRemoval.mutate();
    expect(browser.cookies.has(REMOVAL_COOKIE)).toBe(false);
    expect(owner()).not.toBeNull();
  });

  test("never comes from another site, a sign-in, or while it is off", async () => {
    await linkedPlayer();
    const browser = new Browser(world);
    await expect(
      browser.rpc("https://unrelated.example").forum.startRemoval.mutate(),
    ).rejects.toThrow();
    await browser.go(await browser.startForum(MEMBER));
    expect(browser.cookies.has(REMOVAL_COOKIE)).toBe(false);
    await bringPass(browser);
    world.forumFlag = false;
    for (const name of ["startRemoval", "confirmRemoval", "cancelRemoval"]) {
      const response = await browser.send(`/api/trpc/forum.${name}`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: "{}",
      });
      expect(response.status).toBe(404);
    }
    expect(owner()).not.toBeNull();
  });
});

describe("the forum username", () => {
  test("is shown before a forum user is connected, and not kept", async () => {
    const browser = await world.player();
    await browser.rpc().forum.startLink.mutate();
    await browser.go(world.link("/connect"));
    await browser.go(await browser.proveForum(MEMBER));
    expect(await browser.rpc().connections.pending.query()).toMatchObject({
      preview: {
        theirs: [
          {
            kind: "forum",
            name: "made_up_member",
            userNumber: String(MEMBER),
          },
        ],
      },
    });
    expect(await confirmChange(browser)).toBe("linked");
    expect(await browser.rpc().connections.list.query()).toMatchObject({
      methods: [{ kind: "forum", name: null }, { kind: "minecraft" }],
    });
  });

  test.each([
    ["Made Up", "Made Up"],
    ["<b>Made</b> & Up", "<b>Made</b> & Up"],
    ["a\u{202E}b\u{200B}\n\u{A0}c", "a b c"],
    ["\u{1F600}".repeat(50), "\u{1F600}".repeat(50)],
    [`a${"\u{301}".repeat(40)}b`, `a${"\u{301}".repeat(4)}b`],
    // Made-up words in scripts whose letters carry marks, or have no case.
    [
      "\u{5E9}\u{5C1}\u{5B8}\u{596}\u{5DC}",
      "\u{5E9}\u{5C1}\u{5B8}\u{596}\u{5DC}",
    ],
    ["مُحَمَّد", "مُحَمَّد"],
    ["हिन्दी", "हिन्दी"],
    ["ผู้เล่น", "ผู้เล่น"],
    ["Nguyễn".normalize("NFD"), "Nguyễn".normalize("NFD")],
    ["བསྒྲུབས", "བསྒྲུབས"],
    ["한국어", "한국어"],
    ["玩家", "玩家"],
  ])("%j is shown as %j", async (username, expected) => {
    expect(await shown(username)).toBe(expected);
  });
});

describe("a username that cannot be shown", () => {
  test.each([
    ["too long in emoji", "\u{1F600}".repeat(51)],
    ["too long", "a".repeat(51)],
    ["empty", ""],
    ["zero-width", "\u{200B}\u{2060}"],
    ["a Hangul filler", "\u{3164}"],
    ["blank Braille", "\u{2800}"],
    ["a lone joiner", "\u{34F}"],
    ["only marks", "\u{301}\u{301}"],
  ])("(%s) leads to a message and does nothing", async (_name, username) => {
    const browser = new Browser(world);
    world.redesigned = true;
    const pass = await browser.startForum(MEMBER, { username });
    expect(await browser.go(pass)).toBe("/settings?connect=forum-name");
    expect(await browser.go("/settings?connect=forum-name")).toBe(
      "/accounts?connect=forum-name",
    );
    expect(await bringPass(browser, { username })).toBe(
      "/settings?connect=forum-name",
    );
    expect(browser.session()).toBeNull();
    expect(browser.cookies.has(REMOVAL_COOKIE)).toBe(false);
    expect(owner()).toBeNull();
  });

  test.each([null, 7, undefined])("(%j) refuses the pass", async (username) => {
    expect(await bringPass(new Browser(world), { username })).toBe(
      "/settings?login=expired",
    );
  });
});

describe("the limit on trips to the forum", () => {
  test("holds for one network, writes nothing, and is not Discord's", async () => {
    const browser = new Browser(world);
    const places: (string | null)[] = [];
    for (let trip = 0; trip < 11; trip += 1)
      places.push(await browser.go(await browser.startForum(MEMBER)));
    expect(places.slice(0, 10)).toEqual(
      Array.from({ length: 10 }, () => "/settings"),
    );
    expect(places[10]).toBe("/settings?login=busy");
    expect(browser.cookies.has(ATTEMPT_COOKIE)).toBe(true);
    const other = new Browser(world);
    expect(await other.go(await other.startForum(MEMBER))).toBe("/settings");
    expect(await browser.go(await browser.startSignIn())).toBe("/settings");
    world.clock += 10;
    expect(await browser.go(await browser.startForum(MEMBER))).toBe(
      "/settings",
    );
  });
});
