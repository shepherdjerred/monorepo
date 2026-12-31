import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ATTEMPT_COOKIE } from "./attempts.ts";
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

let world: World;
let store: AccountStore;

beforeEach(() => {
  world = new World();
  ({ store } = world);
  world.clock = TIME + 100;
});
afterEach(() => store.close());

/** Someone signed in with a link from the game. */
async function player(id = PLAYER): Promise<Browser> {
  const browser = new Browser(world);
  await browser.go(world.link("/login", id));
  world.clock += 1;
  return browser;
}

/** Someone signed in with Discord. */
async function discordUser(id = DISCORD_ID, username = "made_up") {
  world.user = { id, username };
  const browser = new Browser(world);
  await browser.go(await browser.startSignIn());
  world.clock += 1;
  return browser;
}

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
  const browser = await player();
  await readyToLink(browser);
  expect(await confirm(browser)).toEqual({ status: "linked", signedIn: true });
  return browser;
}

function kindsOf(browser: Browser): string[] {
  const session = browser.session();
  if (session === null) throw new Error("Expected a live session");
  return store.accounts.identities(session.accountId).map(({ kind }) => kind);
}

/** Puts a forum user on an account, which no route can do. */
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
    const browser = await player();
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
    const later = await discordUser();
    expect(later.session()?.accountId).toBe(account);
  });

  test("works from Discord to a new player", async () => {
    const browser = await discordUser();
    await api(browser).startLink.mutate({ kind: "minecraft" });
    await browser.go(world.link("/connect"));
    await browser.go(await browser.startProof());
    expect(await confirm(browser)).toMatchObject({ status: "linked" });
    expect(await browser.rpc().session.query()).toMatchObject({
      playerId: PLAYER,
    });
  });

  test("shows Discord's account picker", async () => {
    const browser = await player();
    await api(browser).startLink.mutate({ kind: "discord" });
    const { url } = await api(browser).proveWithDiscord.mutate();
    expect(new URL(url).searchParams.get("prompt")).toBe("consent");
  });

  test("ends every session, says why, and keeps this browser signed in", async () => {
    const phone = await player();
    const browser = await player();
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
    const first = await player();
    const second = await player(OTHER_PLAYER);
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
    const browser = await player();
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
    const browser = await player();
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
    const browser = await player();
    await api(browser).startLink.mutate({ kind: "discord" });
    expect(await browser.go(world.link("/connect", PLAYER, changes))).toBe(
      REFUSED,
    );
  });

  test("a connect link works for one change", async () => {
    const browser = await player();
    const link = world.link("/connect");
    await api(browser).startLink.mutate({ kind: "discord" });
    await browser.go(link);
    await browser.go(await browser.startProof());
    await confirm(browser);
    await api(browser).startUnlink.mutate({ kind: "discord" });
    expect(await browser.go(link)).toBe(REFUSED);
  });

  test("another player's link does not prove this account", async () => {
    const browser = await player();
    await api(browser).startLink.mutate({ kind: "discord" });
    expect(await browser.go(world.link("/connect", OTHER_PLAYER))).toBe(WRONG);
  });
});

describe("intents", () => {
  test("a sign-in never links, even with a change open", async () => {
    const browser = await player();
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
    await discordUser();
    const browser = await player();
    const before = browser.session();
    const token = browser.cookies.get(SESSION_COOKIE);
    await api(browser).startLink.mutate({ kind: "discord" });
    await browser.go(await browser.startProof());
    expect(browser.session()).toEqual(before);
    expect(browser.cookies.get(SESSION_COOKIE)).toBe(token);
  });

  test("a proof for one change does not reach the next", async () => {
    const browser = await player();
    await api(browser).startLink.mutate({ kind: "discord" });
    const back = await browser.startProof();
    await api(browser).startLink.mutate({ kind: "discord" });
    expect(await browser.go(back)).toBe(NOTHING);
    expect(await api(browser).pending.query()).toMatchObject({
      needs: ["own", "added"],
    });
  });

  test("a proof is refused once the session has ended", async () => {
    const browser = await player();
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
    const browser = await player();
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
    const browser = await player();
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
    const browser = await player();
    await readyToLink(browser);
    const { id } = await previewOf(browser);
    // Meanwhile this Discord user gets an account, so it is now a merge.
    await discordUser();
    expect(await api(browser).confirm.mutate({ previewId: id })).toEqual({
      status: "changed",
      signedIn: true,
    });
    expect(kindsOf(browser)).toEqual(["minecraft"]);
    expect(await previewOf(browser)).toMatchObject({ outcome: "merge" });
  });

  test("changes when a proof is replaced by another person's", async () => {
    const browser = await player();
    await readyToLink(browser);
    const { id } = await previewOf(browser);
    world.user = { id: OTHER_DISCORD, username: "someone_else" };
    await browser.go(await browser.startProof());
    expect(await api(browser).confirm.mutate({ previewId: id })).toMatchObject({
      status: "changed",
    });
    expect(await previewOf(browser)).toMatchObject({
      theirs: [{ kind: "discord", name: "someone_else" }],
    });
  });

  test("asks again for a proof that ran out, and ends after ten minutes", async () => {
    const browser = await player();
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
    const browser = await player();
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
    const phone = await discordUser();
    const browser = await player();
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
    const again = await discordUser();
    expect(again.session()?.accountId).toBe(survivor);
    expect(kindsOf(again)).toEqual(["discord", "minecraft"]);
  });

  test("refuses accounts that both hold a player, and changes nothing", async () => {
    await linked();
    const browser = await player(OTHER_PLAYER);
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
    "refuses a merge when %s holds a forum user",
    async (side) => {
      const other = await discordUser();
      const browser = await player();
      addForum(side === "yours" ? browser : other, "7654321");
      await readyToLink(browser);
      const preview = await previewOf(browser);
      expect(preview.outcome).toBe("forum-unsupported");
      expect(
        await api(browser).confirm.mutate({ previewId: preview.id }),
      ).toMatchObject({ status: "changed" });
      expect(kindsOf(browser)).not.toContain("discord");
    },
  );

  test("no route accepts a forum account", async () => {
    const browser = await player();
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
  test("ends only the sessions that method started", async () => {
    const browser = await linked();
    const phone = await discordUser();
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
    const after = await discordUser();
    expect(kindsOf(after)).toEqual(["discord"]);
  });

  test("signs this browser out if its own method went", async () => {
    await linked();
    const browser = await discordUser();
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
    const browser = await player();
    const { startUnlink } = api(browser);
    expect(await startUnlink.mutate({ kind: "minecraft" })).toEqual({
      status: "last-sign-in",
    });
    expect(await startUnlink.mutate({ kind: "discord" })).toEqual({
      status: "not-linked",
    });
    // A forum user cannot sign in, so it does not count.
    addForum(browser, "7654321");
    expect(await startUnlink.mutate({ kind: "minecraft" })).toEqual({
      status: "last-sign-in",
    });
  });

  test("two removals at once cannot both succeed", async () => {
    const first = await linked();
    const second = await discordUser();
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

test("a proof stops counting once its method is unlinked elsewhere", async () => {
  const first = await linked();
  const second = await player();
  // The second device proves itself with Discord, to remove Discord.
  await api(second).startUnlink.mutate({ kind: "discord" });
  await second.go(await second.startProof());
  await api(first).startUnlink.mutate({ kind: "discord" });
  await first.go(world.link("/connect"));
  await confirm(first);
  expect(await api(second).pending.query()).toMatchObject({
    needs: ["own"],
    preview: null,
  });
});

describe("the list", () => {
  test("shows the owner the Discord username, and never the ID", async () => {
    const browser = await linked();
    const list = await api(browser).list.query();
    expect(list).toEqual({
      signedIn: true,
      startedWithDiscord: false,
      methods: [
        { kind: "discord", name: "made_up", canUnlink: true },
        { kind: "minecraft", name: PLAYER, canUnlink: true },
      ],
    });
    const stranger = await player(OTHER_PLAYER);
    expect(JSON.stringify(await api(stranger).list.query())).not.toContain(
      "made_up",
    );
    expect(await api(new Browser(world)).list.query()).toEqual({
      signedIn: false,
      ended: null,
    });
  });

  test("no answer during a change holds the Discord ID", async () => {
    await discordUser();
    const browser = await player();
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
    const first = await discordUser(OTHER_DISCORD, "second_account");
    expect(await api(first).list.query()).toMatchObject({
      startedWithDiscord: true,
      methods: [{ kind: "discord", name: "second_account", canUnlink: false }],
    });
    const again = await discordUser(OTHER_DISCORD, "second_account");
    expect(await api(again).list.query()).toMatchObject({
      startedWithDiscord: false,
    });
  });
});

describe("requests from elsewhere", () => {
  test("are refused for every change", async () => {
    const browser = await player();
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
  const browser = await player();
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
