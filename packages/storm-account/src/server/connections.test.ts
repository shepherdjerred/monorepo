import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ATTEMPT_COOKIE } from "./trips/attempts.ts";
import { LOGIN_TTL_SECONDS, SESSION_COOKIE, sessionToken } from "./auth.ts";
import { CHANGE_COOKIE } from "./connections.ts";
import type { Identity } from "./identity.ts";
import type { AccountStore } from "./store.ts";
import { Browser, DISCORD_ID, PLAYER, TIME, World } from "./test-world.ts";

const OTHER_PLAYER = "22222222-2222-4222-8222-222222222222";
const OTHER_DISCORD = "100000000000000002";
const CONFIRM = "/settings?connect=confirm";
const WRONG = "/settings?connect=wrong";
const REFUSED = "/settings?connect=expired";
const NOTHING = "/settings?connect=start";
const DIFFERENT = "/settings?connect=different";

let world: World;
let store: AccountStore;

beforeEach(() => {
  world = new World();
  ({ store } = world);
  world.clock = TIME + 100;
});
afterEach(() => store.close());

const api = (browser: Browser) => browser.rpc().connections;

async function previewOf(browser: Browser) {
  const view = await api(browser).pending.query();
  if (view?.preview == null) throw new Error(JSON.stringify(view));
  return view.preview;
}

async function confirm(browser: Browser) {
  const { id } = await previewOf(browser);
  const result = await api(browser).confirm.mutate({ previewId: id });
  world.clock += 1;
  return result;
}

/** Starts linking Discord to a player's account, with both proofs given. */
async function readyToLink(browser: Browser, id = PLAYER) {
  await api(browser).startLink.mutate({ kind: "discord" });
  expect(await browser.go(world.link("/connect", id))).toBe(CONFIRM);
  expect(await browser.go(await browser.startProof())).toBe(CONFIRM);
}

async function linked(): Promise<Browser> {
  const browser = await world.player();
  await readyToLink(browser);
  expect(await confirm(browser)).toEqual({ status: "linked", signedIn: true });
  return browser;
}

function kindsOf(browser: Browser): string[] {
  const session = browser.session();
  if (session === null) throw new Error("Expected a live session");
  return store.accounts.identities(session.accountId).map(({ kind }) => kind);
}

/** Puts a forum user on an account without going through the routes. */
function addForum(browser: Browser, subject: string): void {
  const session = browser.session();
  const token = browser.cookies.get(SESSION_COOKIE);
  if (session === null || token === undefined) throw new Error("Signed out");
  const proof = (identity: Identity) => ({
    nonce: crypto.randomUUID(),
    identity,
    issuedAt: world.clock,
    expiresAt: world.clock + 60,
  });
  const result = store.accounts.link(
    token,
    {
      own: proof(session.source),
      added: proof({ kind: "forum", subject }),
    },
    world.clock,
  );
  if (result.status !== "linked") throw new Error(result.status);
  browser.cookies.set(SESSION_COOKIE, result.session.token);
  world.clock += 1;
}

describe("linking", () => {
  test("needs both proofs and a confirmation, then either method signs in", async () => {
    const browser = await world.player();
    const account = browser.session()?.accountId;
    expect(await api(browser).startLink.mutate({ kind: "discord" })).toEqual({
      status: "started",
    });
    expect(await api(browser).pending.query()).toMatchObject({
      action: "link",
      needs: ["own", "added"],
      preview: null,
    });
    await browser.go(await browser.startProof());
    expect(await api(browser).pending.query()).toMatchObject({
      needs: ["own"],
      preview: null,
    });
    await browser.go(world.link("/connect"));
    expect(await previewOf(browser)).toMatchObject({
      outcome: "link",
      yours: [{ kind: "minecraft", name: PLAYER }],
      theirs: [{ kind: "discord", name: "made_up" }],
    });
    // Nothing has changed until it is confirmed.
    expect(kindsOf(browser)).toEqual(["minecraft"]);
    await confirm(browser);
    expect(kindsOf(browser)).toEqual(["discord", "minecraft"]);
    expect(browser.cookies.has(CHANGE_COOKIE)).toBe(false);
    const later = await world.discordUser();
    expect(later.session()?.accountId).toBe(account);
  });

  test("works from Discord to a new player", async () => {
    const browser = await world.discordUser();
    await api(browser).startLink.mutate({ kind: "minecraft" });
    await browser.go(world.link("/connect"));
    await browser.go(await browser.startProof());
    expect(await confirm(browser)).toMatchObject({ status: "linked" });
    expect(await browser.rpc().session.query()).toMatchObject({
      playerId: PLAYER,
    });
  });

  test("shows Discord's account picker", async () => {
    const browser = await world.player();
    await api(browser).startLink.mutate({ kind: "discord" });
    const { url } = await api(browser).proveWithDiscord.mutate();
    expect(new URL(url).searchParams.get("prompt")).toBe("consent");
  });

  test("ends every session, says why, and keeps this browser signed in", async () => {
    const phone = await world.player();
    const browser = await world.player();
    const end = browser.session()?.expiresAt;
    await readyToLink(browser);
    await confirm(browser);
    expect(phone.session()).toBeNull();
    expect(await api(phone).list.query()).toEqual({
      signedIn: false,
      ended: "linked",
    });
    expect(browser.session()?.expiresAt).toBe(end);
  });

  test("refuses a kind the account already has", async () => {
    const browser = await linked();
    expect(await api(browser).startLink.mutate({ kind: "discord" })).toEqual({
      status: "kind-taken",
    });
  });

  test("two accounts racing for one Discord user leave it on one", async () => {
    const first = await world.player();
    const second = await world.player(OTHER_PLAYER);
    await readyToLink(first);
    await readyToLink(second, OTHER_PLAYER);
    const previews = [await previewOf(first), await previewOf(second)];
    expect(previews.map(({ outcome }) => outcome)).toEqual(["link", "link"]);
    const results = await Promise.all(
      [first, second].map(async (browser, index) =>
        api(browser).confirm.mutate({ previewId: previews[index]?.id ?? "" }),
      ),
    );
    expect(new Set(results.map(({ status }) => status))).toEqual(
      new Set(["linked", "changed"]),
    );
    // Linking cut off older proofs, so the loser must prove Discord again.
    const loser = results[0]?.status === "changed" ? first : second;
    expect(await api(loser).pending.query()).toMatchObject({
      needs: ["added"],
      preview: null,
    });
    expect(kindsOf(loser)).toEqual(["minecraft"]);
  });
});

describe("the two kinds of link from the game", () => {
  test("a sign-in link never proves a player for a change", async () => {
    const browser = await world.player();
    await api(browser).startLink.mutate({ kind: "discord" });
    const link = world.link("/login").replace("/login", "/connect");
    expect(await browser.go(link)).toBe(REFUSED);
    expect(await api(browser).pending.query()).toMatchObject({
      needs: ["own", "added"],
    });
  });

  test("a connect link never signs anyone in", async () => {
    const browser = new Browser(world);
    const link = world.link("/connect");
    expect(await browser.go(link.replace("/connect", "/login"))).toBe(
      "/settings?login=expired",
    );
    expect(await browser.go(link)).toBe(NOTHING);
    expect(browser.cookies.size).toBe(0);
  });

  test("a sign-in link during a change signs in, and drops the change", async () => {
    const browser = await world.player();
    await readyToLink(browser);
    await browser.go(world.link("/login"));
    expect(await api(browser).pending.query()).toBeNull();
    expect(kindsOf(browser)).toEqual(["minecraft"]);
  });

  test.each([
    ["another purpose", { purpose: "sign-in" }],
    ["a long life", { expiresAt: TIME + 9999 }],
    ["a past end", { expiresAt: TIME }],
  ])("refuses a connect link with %s", async (_, changes) => {
    const browser = await world.player();
    await api(browser).startLink.mutate({ kind: "discord" });
    expect(await browser.go(world.link("/connect", PLAYER, changes))).toBe(
      REFUSED,
    );
  });

  test("a connect link works for one change", async () => {
    const browser = await world.player();
    const link = world.link("/connect");
    await api(browser).startLink.mutate({ kind: "discord" });
    await browser.go(link);
    await browser.go(await browser.startProof());
    await confirm(browser);
    await api(browser).startUnlink.mutate({ kind: "discord" });
    expect(await browser.go(link)).toBe(REFUSED);
  });

  test("another player's link does not prove this account", async () => {
    const browser = await world.player();
    await api(browser).startLink.mutate({ kind: "discord" });
    expect(await browser.go(world.link("/connect", OTHER_PLAYER))).toBe(WRONG);
  });
});

describe("intents", () => {
  test("a sign-in never links, even with a change open", async () => {
    const browser = await world.player();
    const account = browser.session()?.accountId ?? "";
    await api(browser).startLink.mutate({ kind: "discord" });
    await browser.go(world.link("/connect"));
    expect(await browser.go(await browser.startSignIn())).toBe("/settings");
    expect(browser.session()?.accountId).not.toBe(account);
    expect(store.accounts.identities(account).map(({ kind }) => kind)).toEqual([
      "minecraft",
    ]);
  });

  test("a proof never changes who is signed in", async () => {
    await world.discordUser();
    const browser = await world.player();
    const before = browser.session();
    const token = browser.cookies.get(SESSION_COOKIE);
    await api(browser).startLink.mutate({ kind: "discord" });
    await browser.go(await browser.startProof());
    expect(browser.session()).toEqual(before);
    expect(browser.cookies.get(SESSION_COOKIE)).toBe(token);
  });

  test("a proof for one change does not reach the next", async () => {
    const browser = await world.player();
    await api(browser).startLink.mutate({ kind: "discord" });
    const back = await browser.startProof();
    await api(browser).startLink.mutate({ kind: "discord" });
    expect(await browser.go(back)).toBe(NOTHING);
    expect(await api(browser).pending.query()).toMatchObject({
      needs: ["own", "added"],
    });
  });

  test("a proof is refused once the session has ended", async () => {
    const browser = await world.player();
    await api(browser).startLink.mutate({ kind: "discord" });
    const back = await browser.startProof();
    const normal = world.answer;
    world.answer = (url) => {
      store.signOut(browser.cookies.get(SESSION_COOKIE) ?? "");
      return normal(url);
    };
    expect(await browser.go(back)).toBe(NOTHING);
  });

  test("a proof callback is refused in another browser, and once used", async () => {
    const browser = await world.player();
    await api(browser).startLink.mutate({ kind: "discord" });
    const back = await browser.startProof();
    const twin = browser.copy();
    expect(await new Browser(world).go(back)).toBe("/settings?login=expired");
    expect(await browser.go(back)).toBe(CONFIRM);
    expect(await twin.go(back)).toBe("/settings?login=expired");
  });
});

describe("a stolen session", () => {
  test("cannot join a change its owner began", async () => {
    const browser = await world.player();
    await api(browser).startLink.mutate({ kind: "discord" });
    await browser.go(world.link("/connect"));
    const thief = new Browser(world);
    const token = browser.cookies.get(SESSION_COOKIE) ?? "";
    thief.cookies.set(SESSION_COOKIE, token);
    expect(await api(thief).pending.query()).toBeNull();
    await expect(thief.startProof()).rejects.toThrow("Start again");
    // Nor with a made-up browser secret.
    thief.cookies.set(CHANGE_COOKIE, sessionToken());
    await expect(thief.startProof()).rejects.toThrow("Start again");
  });

  test("cannot link, merge or unlink without proving the account", async () => {
    const owner = await linked();
    const thief = owner.copy();
    await api(thief).startUnlink.mutate({ kind: "minecraft" });
    world.user = { id: OTHER_DISCORD, username: "thief" };
    expect(await thief.go(await thief.startProof())).toBe(WRONG);
    expect(await api(thief).pending.query()).toMatchObject({ preview: null });
    expect(
      await api(thief).confirm.mutate({ previewId: "made-up" }),
    ).toMatchObject({ status: "changed" });
    expect(kindsOf(thief)).toEqual(["discord", "minecraft"]);
  });
});

describe("the preview", () => {
  test("confirms only what was shown", async () => {
    const browser = await world.player();
    await readyToLink(browser);
    const { id } = await previewOf(browser);
    // Meanwhile this Discord user gets an account, so it is now a merge.
    await world.discordUser();
    expect(await api(browser).confirm.mutate({ previewId: id })).toEqual({
      status: "changed",
      signedIn: true,
    });
    expect(kindsOf(browser)).toEqual(["minecraft"]);
    expect(await previewOf(browser)).toMatchObject({ outcome: "merge" });
  });

  test("keeps the person it showed when someone else is proven", async () => {
    const browser = await world.player();
    await readyToLink(browser);
    const { id } = await previewOf(browser);
    world.user = { id: OTHER_DISCORD, username: "someone_else" };
    expect(await browser.go(await browser.startProof())).toBe(DIFFERENT);
    expect(await previewOf(browser)).toMatchObject({
      id,
      theirs: [{ kind: "discord", name: "made_up" }],
    });
    expect(await confirm(browser)).toMatchObject({ status: "linked" });
  });

  test("takes another proof once the first ran out", async () => {
    const old = world.link("/connect", OTHER_PLAYER);
    world.clock += LOGIN_TTL_SECONDS - 10;
    const discord = await world.discordUser();
    await api(discord).startLink.mutate({ kind: "minecraft" });
    await discord.go(old);
    world.clock += 10;
    expect(await discord.go(world.link("/connect"))).toBe(CONFIRM);
  });

  test("asks again for a proof that ran out, and ends after ten minutes", async () => {
    const browser = await world.player();
    const link = world.link("/connect");
    world.clock += LOGIN_TTL_SECONDS - 10;
    await api(browser).startLink.mutate({ kind: "discord" });
    await browser.go(link);
    await browser.go(await browser.startProof());
    const { id } = await previewOf(browser);
    world.clock += 10;
    expect(await api(browser).pending.query()).toMatchObject({
      needs: ["own"],
      preview: null,
    });
    expect(await api(browser).confirm.mutate({ previewId: id })).toMatchObject({
      status: "changed",
    });
    world.clock += LOGIN_TTL_SECONDS - 10;
    expect(await api(browser).pending.query()).toBeNull();
  });

  test("cancelling forgets the change", async () => {
    const browser = await world.player();
    await readyToLink(browser);
    const { id } = await previewOf(browser);
    const twin = browser.copy();
    await api(browser).cancel.mutate();
    expect(await api(twin).confirm.mutate({ previewId: id })).toMatchObject({
      status: "nothing-pending",
    });
  });
});

describe("merging", () => {
  test("joins two proven accounts and ends the other device's session", async () => {
    const phone = await world.discordUser();
    const browser = await world.player();
    const survivor = browser.session()?.accountId;
    await readyToLink(browser);
    expect(await previewOf(browser)).toMatchObject({
      outcome: "merge",
      theirs: [{ kind: "discord", name: "made_up" }],
    });
    expect(await confirm(browser)).toEqual({
      status: "merged",
      signedIn: true,
    });
    expect(await api(phone).list.query()).toEqual({
      signedIn: false,
      ended: "merged",
    });
    // Signing in again on that device opens the combined account.
    const again = await world.discordUser();
    expect(again.session()?.accountId).toBe(survivor);
    expect(kindsOf(again)).toEqual(["discord", "minecraft"]);
  });

  test("refuses accounts that both hold a player, and changes nothing", async () => {
    await linked();
    const browser = await world.player(OTHER_PLAYER);
    await readyToLink(browser, OTHER_PLAYER);
    const preview = await previewOf(browser);
    expect(preview).toMatchObject({
      outcome: "kind-conflict",
      conflicts: ["minecraft"],
    });
    expect(
      await api(browser).confirm.mutate({ previewId: preview.id }),
    ).toMatchObject({ status: "changed" });
    expect(kindsOf(browser)).toEqual(["minecraft"]);
  });

  test.each(["yours", "theirs"])(
    "merges when %s holds a forum user, and shows it first",
    async (side) => {
      const other = await world.discordUser();
      const browser = await world.player();
      addForum(side === "yours" ? browser : other, "7654321");
      await readyToLink(browser);
      const preview = await previewOf(browser);
      expect(preview.outcome).toBe("merge");
      expect(preview[side === "yours" ? "yours" : "theirs"]).toContainEqual({
        kind: "forum",
        name: null,
      });
      expect(await confirm(browser)).toMatchObject({ status: "merged" });
      expect(kindsOf(browser)).toEqual(["discord", "forum", "minecraft"]);
    },
  );

  test("the routes for Minecraft and Discord refuse the forum", async () => {
    const browser = await world.player();
    for (const path of ["startLink", "startUnlink"]) {
      const response = await browser.send(`/api/trpc/connections.${path}`, {
        method: "POST",
        headers: {
          origin: "https://account.example.com",
          "content-type": "application/json",
        },
        body: JSON.stringify({ kind: "forum" }),
      });
      expect(response.status).toBe(400);
    }
  });
});

describe("unlinking", () => {
  test("ends every other session and keeps this browser signed in", async () => {
    const browser = await linked();
    const phone = await world.discordUser();
    await api(browser).startUnlink.mutate({ kind: "discord" });
    await browser.go(world.link("/connect"));
    expect(await confirm(browser)).toEqual({
      status: "unlinked",
      signedIn: true,
    });
    expect(await api(phone).list.query()).toEqual({
      signedIn: false,
      ended: "unlinked",
    });
    // That Discord user now opens a new account.
    const after = await world.discordUser();
    expect(kindsOf(after)).toEqual(["discord"]);
  });

  test("signs this browser out if its own method went", async () => {
    await linked();
    const browser = await world.discordUser();
    await api(browser).startUnlink.mutate({ kind: "discord" });
    await browser.go(await browser.startProof());
    expect(await confirm(browser)).toEqual({
      status: "unlinked",
      signedIn: false,
    });
    expect(await api(browser).list.query()).toEqual({
      signedIn: false,
      ended: "unlinked",
    });
  });

  test("refuses the last method, and a method that is not there", async () => {
    const browser = await world.player();
    const { startUnlink } = api(browser);
    expect(await startUnlink.mutate({ kind: "minecraft" })).toEqual({
      status: "last-sign-in",
    });
    expect(await startUnlink.mutate({ kind: "discord" })).toEqual({
      status: "not-linked",
    });
    // The forum is switched off, so it does not count.
    world.forumFlag = false;
    addForum(browser, "7654321");
    expect(await startUnlink.mutate({ kind: "minecraft" })).toEqual({
      status: "last-sign-in",
    });
  });

  test("two removals at once cannot both succeed", async () => {
    const first = await linked();
    const second = await world.discordUser();
    await api(first).startUnlink.mutate({ kind: "discord" });
    await first.go(world.link("/connect"));
    await api(second).startUnlink.mutate({ kind: "minecraft" });
    await second.go(await second.startProof());
    const results = [await confirm(first)];
    results.push(
      await api(second).confirm.mutate({ previewId: "whatever it was" }),
    );
    expect(results.map(({ status }) => status)).toEqual([
      "unlinked",
      "nothing-pending",
    ]);
    expect(kindsOf(first)).toEqual(["minecraft"]);
  });
});

/** The owner's own Minecraft links, handed to someone else. */
async function intruder() {
  const attacker = await world.player();
  await api(attacker).startLink.mutate({ kind: "discord" });
  await attacker.go(world.link("/connect"));
  world.user = { id: OTHER_DISCORD, username: "intruder" };
  await attacker.go(await attacker.startProof());
  expect(await confirm(attacker)).toMatchObject({ status: "linked" });
  return attacker;
}

/** What a player does after a notice: sign in from the game and unlink. */
async function removeDiscordFromMinecraft() {
  const owner = await world.player();
  await api(owner).startUnlink.mutate({ kind: "discord" });
  await owner.go(world.link("/connect"));
  expect(await confirm(owner)).toEqual({ status: "unlinked", signedIn: true });
  return owner;
}

describe("undoing it from Minecraft", () => {
  test("ends an intruder's session that began with a shared link", async () => {
    const attacker = await intruder();
    expect(attacker.session()?.source.kind).toBe("minecraft");
    // Links the intruder still holds, from before the player acted.
    const [login, connect] = [world.link("/login"), world.link("/connect")];
    const owner = await removeDiscordFromMinecraft();
    expect(attacker.session()).toBeNull();
    expect(await api(attacker).list.query()).toEqual({
      signedIn: false,
      ended: "unlinked",
    });
    expect(await new Browser(world).go(login)).toBe("/settings?login=expired");
    await api(owner).startLink.mutate({ kind: "discord" });
    expect(await owner.go(connect)).toBe(REFUSED);
    expect(kindsOf(owner)).toEqual(["minecraft"]);
  });

  test("works after a shared connect link pulled the player into another account", async () => {
    const attacker = await world.discordUser(OTHER_DISCORD, "intruder");
    await api(attacker).startLink.mutate({ kind: "minecraft" });
    await attacker.go(await attacker.startProof());
    await attacker.go(world.link("/connect"));
    expect(await confirm(attacker)).toMatchObject({ status: "linked" });
    expect(store.notices.waiting(undefined)).toMatchObject([
      { playerId: PLAYER, action: "added", kind: "discord" },
    ]);

    const owner = await removeDiscordFromMinecraft();
    expect(attacker.session()).toBeNull();
    const back = await world.discordUser(OTHER_DISCORD, "intruder");
    expect(back.session()?.accountId).not.toBe(owner.session()?.accountId);
    expect(kindsOf(back)).toEqual(["discord"]);
    expect(await back.rpc().session.query()).toBeNull();
    expect(kindsOf(owner)).toEqual(["minecraft"]);
  });
});

describe("a link that a page loads on its own", () => {
  test.each(["image", "iframe", "empty"])(
    "proves nothing as %s, and still works after",
    async (destination) => {
      const browser = await world.discordUser();
      await api(browser).startLink.mutate({ kind: "minecraft" });
      const link = world.link("/connect");
      const response = await browser.send(link, {
        headers: { "sec-fetch-dest": destination },
      });
      expect(response.status).toBe(403);
      expect(await api(browser).pending.query()).toMatchObject({
        needs: ["own", "added"],
      });
      const opened = await browser.send(link, {
        headers: { "sec-fetch-dest": "document" },
      });
      expect(opened.headers.get("Location")).toBe(CONFIRM);
    },
  );

  test("cannot swap the player a change already has", async () => {
    const browser = await world.discordUser();
    await api(browser).startLink.mutate({ kind: "minecraft" });
    await browser.go(world.link("/connect"));
    await browser.go(await browser.startProof());
    const { id } = await previewOf(browser);
    expect(await browser.go(world.link("/connect", OTHER_PLAYER))).toBe(
      DIFFERENT,
    );
    expect(await previewOf(browser)).toMatchObject({
      id,
      theirs: [{ kind: "minecraft", name: PLAYER }],
    });
  });
});

describe("what a shared link reveals", () => {
  test("a connect link shows the methods beside the player by kind only", async () => {
    await linked();
    const attacker = await world.discordUser(OTHER_DISCORD, "intruder");
    await api(attacker).startLink.mutate({ kind: "minecraft" });
    await attacker.go(await attacker.startProof());
    await attacker.go(world.link("/connect"));
    const preview = await previewOf(attacker);
    expect(preview).toMatchObject({
      outcome: "kind-conflict",
      yours: [{ kind: "discord", name: "intruder" }],
      theirs: [
        { kind: "discord", name: null },
        { kind: "minecraft", name: PLAYER },
      ],
    });
    expect(JSON.stringify(preview)).not.toContain("made_up");
  });

  test("a sign-in link shows no Discord username until Discord is proven", async () => {
    await linked();
    const browser = await world.player();
    const discord = async () => {
      const list = await api(browser).list.query();
      return list.signedIn
        ? list.methods.find(({ kind }) => kind === "discord")
        : undefined;
    };
    expect(await discord()).toMatchObject({ name: null });
    await api(browser).startUnlink.mutate({ kind: "discord" });
    await browser.go(world.link("/connect"));
    expect(await discord()).toMatchObject({ name: null });
    expect(await previewOf(browser)).toMatchObject({
      yours: [
        { kind: "discord", name: null },
        { kind: "minecraft", name: PLAYER },
      ],
    });
    await api(browser).startUnlink.mutate({ kind: "minecraft" });
    await browser.go(await browser.startProof());
    expect(await discord()).toMatchObject({ name: "made_up" });
    // That proof stops counting, though the change is still open.
    store.accounts.endSessionsFrom(
      { kind: "discord", subject: DISCORD_ID },
      {
        issuedThrough: world.clock,
        startedBefore: world.clock + 1,
        endsRemovals: true,
      },
      world.clock,
    );
    expect(await discord()).toMatchObject({ name: null });
  });
});

test("Discord stops counting as a way back in the moment it is switched off", async () => {
  const browser = await linked();
  await api(browser).startUnlink.mutate({ kind: "minecraft" });
  await browser.go(world.link("/connect"));
  const { id } = await previewOf(browser);
  // The request is let in, and then the flag goes off.
  const answers = [true, false];
  world.readFlag = () => Promise.resolve(answers.shift() ?? false);
  expect(await api(browser).confirm.mutate({ previewId: id })).toMatchObject({
    status: "last-sign-in",
  });
  expect(kindsOf(browser)).toEqual(["discord", "minecraft"]);
});

describe("the list", () => {
  test("shows the Discord username to a Discord session, and never the ID", async () => {
    await linked();
    const browser = await world.discordUser();
    const list = await api(browser).list.query();
    expect(JSON.stringify(list)).not.toContain(DISCORD_ID);
    expect(list).toEqual({
      signedIn: true,
      startedWithDiscord: false,
      signedInWith: "discord",
      methods: [
        { kind: "discord", name: "made_up", canUnlink: true },
        { kind: "minecraft", name: PLAYER, canUnlink: true },
      ],
    });
    const stranger = await world.player(OTHER_PLAYER);
    expect(JSON.stringify(await api(stranger).list.query())).not.toContain(
      "made_up",
    );
    expect(await api(new Browser(world)).list.query()).toEqual({
      signedIn: false,
      ended: null,
    });
  });

  test("no answer during a change holds the Discord ID", async () => {
    await world.discordUser();
    const browser = await world.player();
    await readyToLink(browser);
    const seen = [
      await api(browser).pending.query(),
      await api(browser).list.query(),
      await confirm(browser),
      await api(browser).list.query(),
    ];
    expect(JSON.stringify(seen)).not.toContain(DISCORD_ID);
  });

  test("names the Discord user when a sign-in made a new account", async () => {
    const first = await world.discordUser(OTHER_DISCORD, "second_account");
    expect(await api(first).list.query()).toMatchObject({
      startedWithDiscord: true,
      methods: [{ kind: "discord", name: "second_account", canUnlink: false }],
    });
    const again = await world.discordUser(OTHER_DISCORD, "second_account");
    expect(await api(again).list.query()).toMatchObject({
      startedWithDiscord: false,
    });
  });
});

describe("requests from elsewhere", () => {
  test("are refused for every change", async () => {
    const browser = await world.player();
    await readyToLink(browser);
    const { id } = await previewOf(browser);
    const cookies = new Map(browser.cookies);
    const elsewhere = browser.rpc("https://unrelated.example").connections;
    for (const attempt of [
      () => elsewhere.startLink.mutate({ kind: "discord" }),
      () => elsewhere.startUnlink.mutate({ kind: "minecraft" }),
      () => elsewhere.proveWithDiscord.mutate(),
      () => elsewhere.confirm.mutate({ previewId: id }),
      () => elsewhere.cancel.mutate(),
      () => elsewhere.signOutEverywhere.mutate(),
    ])
      await expect(attempt()).rejects.toThrow();
    expect(browser.cookies).toEqual(cookies);
    expect(await previewOf(browser)).toMatchObject({ id });
  });

  test("need a session", async () => {
    const nobody = new Browser(world);
    expect(await api(nobody).startLink.mutate({ kind: "discord" })).toEqual({
      status: "signed-out",
    });
    expect(nobody.cookies.size).toBe(0);
    expect(await api(nobody).confirm.mutate({ previewId: "x" })).toEqual({
      status: "nothing-pending",
      signedIn: false,
    });
  });
});

/** Counts the visitors refused in two minutes of one flood request a second. */
async function refusedIn(
  addressAt: (second: number) => string | null,
  visitorEvery = 1,
) {
  let refused = 0;
  for (let second = 0; second < 120; second++) {
    world.clock += 1;
    world.answer = () => new Response(null, { status: 400 });
    const flood = new Browser(world);
    flood.address = addressAt(second);
    await flood.go(await flood.startSignIn());
    if (second % visitorEvery !== 0) continue;
    const visitor = new Browser(world);
    const place = await visitor.go(await visitor.startSignIn());
    if (place !== "/settings?login=failed") refused++;
  }
  return refused;
}

describe("too many trips to Discord", () => {
  test("are told to wait without calling it or using the state up", async () => {
    const waiting = new Browser(world);
    const back = await waiting.startSignIn();
    world.answer = () => new Response(null, { status: 400 });
    for (let i = 0; i < 30; i++) {
      const browser = new Browser(world);
      expect(await browser.go(await browser.startSignIn())).toBe(
        "/settings?login=failed",
      );
    }
    const calls = world.sent.length;
    expect(await waiting.go(back)).toBe("/settings?login=busy");
    expect(world.sent).toHaveLength(calls);
    expect(waiting.cookies.has(ATTEMPT_COOKIE)).toBe(true);
    // The same trip works once there is room again.
    world.clock += 1;
    world.answer = new World().answer;
    expect(await waiting.go(back)).toBe("/settings");
  });

  test.each([
    ["one address", () => "192.0.2.7"],
    // A home gets a whole /64, often a /56, and sometimes a /48.
    ["one IPv6 /64", (n: number) => `2001:db8:ffff:1:${n.toString(16)}::1`],
    ["one IPv6 /56", (n: number) => `2001:db8:ffff:${n.toString(16)}::1`],
    ["requests that name no address", () => null],
    ["addresses we cannot read", (n: number) => `made-up-${String(n)}`],
  ])("a flood from %s does not stop anyone else", async (_, addressAt) => {
    expect(await refusedIn(addressAt)).toBe(0);
  });

  test("a flood from one IPv6 /48 leaves most of the room to others", async () => {
    // It may take a quarter of the shared rate, so not a visitor every second.
    expect(
      await refusedIn((n) => `2001:db8:ffff:${n.toString(16)}00::1`, 2),
    ).toBe(0);
  });

  test.each([
    // The flood stays in one network, and the visitor is just outside it.
    [
      "/64",
      (n: number) => `2001:db8:ffff:1:${n.toString(16)}::1`,
      "2001:db8:ffff:2::1",
    ],
    [
      "/56",
      (n: number) => `2001:db8:ffff:${n.toString(16)}::1`,
      "2001:db8:ffff:100::1",
    ],
  ])(
    "a flood from one %s leaves room for its neighbour",
    async (_, addressAt, neighbour) => {
      // Half the shared rate, so that only the limits by network can refuse.
      await refusedIn(addressAt, 2);
      world.answer = new World().answer;
      const browser = new Browser(world);
      browser.address = neighbour;
      expect(await browser.go(await browser.startSignIn())).toBe("/settings");
    },
  );

  test("cancelling at Discord stores nothing, however often", async () => {
    const record = vi.spyOn(store, "useOnce");
    const browser = new Browser(world);
    for (let i = 0; i < 40; i++) {
      const back = await browser.startSignIn({
        error: "access_denied",
        code: null,
      });
      expect(await browser.go(back)).toBe("/settings?login=cancelled");
      expect(browser.cookies.has(ATTEMPT_COOKIE)).toBe(false);
    }
    expect(record).not.toHaveBeenCalled();
    expect(world.sent).toEqual([]);
  });

  test("an address may try ten times, and then again as time passes", async () => {
    const tries = async () => {
      const browser = new Browser(world);
      browser.address = "192.0.2.7";
      return browser.go(await browser.startSignIn());
    };
    for (let i = 0; i < 10; i++) expect(await tries()).toBe("/settings");
    expect(await tries()).toBe("/settings?login=busy");
    world.clock += 10;
    expect(await tries()).toBe("/settings");
    expect(await tries()).toBe("/settings?login=busy");
  });

  test("says the same when Discord itself asks us to wait", async () => {
    world.answer = () => new Response(null, { status: 429 });
    const browser = new Browser(world);
    expect(await browser.go(await browser.startSignIn())).toBe(
      "/settings?login=busy",
    );
    expect(world.reported).toHaveBeenCalledOnce();
  });
});

test("with the flag off, nothing here exists and an open change does nothing", async () => {
  const browser = await world.player();
  await readyToLink(browser);
  world.flag = false;
  const missing = await browser.send("/made-up");
  const connect = await browser.send(world.link("/connect"));
  expect(connect.status).toBe(404);
  expect(await connect.text()).toBe(await missing.text());
  await expect(api(browser).list.query()).rejects.toMatchObject({
    data: { code: "NOT_FOUND" },
  });
  await expect(
    api(browser).confirm.mutate({ previewId: "x" }),
  ).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
  // Signing in from the game still works.
  expect(await browser.go(world.link("/login"))).toBe("/settings");
  expect(kindsOf(browser)).toEqual(["minecraft"]);
});
