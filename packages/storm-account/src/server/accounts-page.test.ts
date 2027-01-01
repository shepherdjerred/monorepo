import { tmpdir } from "node:os";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import {
  Browser,
  DISCORD_ID,
  FORUM_ORIGIN,
  TIME,
  World,
} from "./test-world.ts";

const root = `${tmpdir()}/storm-account-pages-${crypto.randomUUID()}`;
const page = Bun.file(`${root}/next.html`);
let world: World;

beforeAll(async () => {
  await page.write('<html lang="en">redesigned</html>');
});
afterAll(async () => page.delete());

beforeEach(() => {
  world = new World(root);
  world.redesigned = true;
  world.app = world.build();
  world.clock = TIME + 100;
});
afterEach(() => {
  world.store.close();
});

async function player(): Promise<Browser> {
  const browser = new Browser(world);
  await browser.go(world.link("/login"));
  world.clock += 1;
  return browser;
}

async function discord(): Promise<Browser> {
  const browser = new Browser(world);
  await browser.go(await browser.startSignIn());
  world.clock += 1;
  return browser;
}

/** Connects the other of Minecraft and Discord to the browser's account. */
async function connectOther(
  browser: Browser,
  kind: "minecraft" | "discord" = "discord",
): Promise<void> {
  const { connections } = browser.rpc();
  await connections.startLink.mutate({ kind });
  await browser.go(world.link("/connect"));
  await browser.go(await browser.startProof());
  const view = await connections.pending.query();
  await connections.confirm.mutate({ previewId: view?.preview?.id ?? "" });
  world.clock += 1;
}

const load = async (path: string) => {
  const response = await world.app.request(path);
  return { status: response.status, text: await response.text() };
};

describe("the page", () => {
  test("is there only while both flags are on", async () => {
    expect(await load("/accounts")).toEqual({
      status: 200,
      text: `<html data-connections="minecraft discord forum" data-forum-sign-out="${FORUM_ORIGIN}/storm-sign-out-others/" lang="en">redesigned</html>`,
    });
    world.forumFlag = false;
    expect(await load("/accounts")).toEqual({
      status: 200,
      text: '<html data-connections="minecraft discord" lang="en">redesigned</html>',
    });
    world.flag = false;
    expect(await load("/accounts")).toMatchObject({ status: 404 });
    expect(await load("/settings")).toEqual({
      status: 200,
      text: '<html lang="en">redesigned</html>',
    });
    world.flag = true;
    world.redesigned = false;
    expect(await load("/accounts")).toMatchObject({ status: 404 });
  });

  test("offers no Discord without its secret", async () => {
    world.app = world.build(null);
    const { text } = await load("/settings");
    expect(text).toContain('data-connections="minecraft forum"');
  });

  test("gets the result of a change, and settings the result of a sign-in", async () => {
    const browser = await player();
    expect(await browser.go("/settings?connect=wrong")).toBe(
      "/accounts?connect=wrong",
    );
    expect(await browser.go("/settings?connect=//evil.example")).toBeNull();
    expect(await browser.go("/settings?login=cancelled")).toBeNull();
    await browser.rpc().connections.startLink.mutate({ kind: "discord" });
    expect(await browser.go("/settings?login=cancelled")).toBe(
      "/accounts?login=cancelled",
    );
    world.flag = false;
    expect(await browser.go("/settings?connect=wrong")).toBeNull();
  });
});

describe("recent changes", () => {
  test("list what happened, newest first, and never who", async () => {
    const browser = await player();
    await connectOther(browser);
    const recent = await browser.rpc().connections.recent.query();
    expect(recent).toEqual([
      { id: 2, at: TIME + 101, action: "link", kind: "discord" },
      { id: 1, at: TIME + 100, action: "link", kind: "minecraft" },
    ]);
    expect(JSON.stringify(recent)).not.toContain(DISCORD_ID);
  });

  test("keep what happened before a merge", async () => {
    const browser = await player();
    const withDiscord = await discord();
    await connectOther(withDiscord, "minecraft");
    expect(await withDiscord.rpc().connections.recent.query()).toMatchObject([
      { action: "merge", kind: "minecraft" },
      { action: "link", kind: "discord" },
      { action: "link", kind: "minecraft" },
    ]);
    expect(browser.session()).toBeNull();
  });

  test("are for the account's own browsers", async () => {
    await player();
    const nobody = new Browser(world);
    expect(await nobody.rpc().connections.recent.query()).toEqual([]);
    const other = new Browser(world);
    await other.go(
      world.link("/login", "22222222-2222-4222-8222-222222222222"),
    );
    expect(await other.rpc().connections.recent.query()).toHaveLength(1);
  });
});

const signOut = async (browser: Browser) => {
  const result = await browser.rpc().connections.signOutEverywhere.mutate();
  world.clock += 1;
  return result.status;
};

const kindsOf = (browser: Browser) =>
  world.store.accounts
    .identities(browser.session()?.accountId ?? "")
    .map(({ kind }) => kind);

/** Asks to remove Discord, and proves the player as a link from the game does. */
async function startRemoval(browser: Browser): Promise<string> {
  const { connections } = browser.rpc();
  await connections.startUnlink.mutate({ kind: "discord" });
  await browser.go(world.link("/connect"));
  const view = await connections.pending.query();
  return view?.preview?.id ?? "";
}

describe("signing out everywhere from Minecraft", () => {
  test("ends every browser's session and refuses links made before", async () => {
    const browser = await player();
    await connectOther(browser);
    const phone = await player();
    const withDiscord = await discord();
    const stranger = new Browser(world);
    await stranger.go(
      world.link("/login", "22222222-2222-4222-8222-222222222222"),
    );
    const oldLink = world.link("/login");
    const oldTrip = await new Browser(world).startSignIn();
    world.clock += 1;

    expect(await signOut(browser)).toBe("everywhere");
    expect(browser.cookies.size).toBe(0);
    expect(phone.session()).toBeNull();
    expect(withDiscord.session()).toBeNull();
    expect(stranger.session()).not.toBeNull();
    expect(await phone.rpc().connections.list.query()).toEqual({
      signedIn: false,
      ended: null,
    });

    const late = new Browser(world);
    expect(await late.go(oldLink)).toBe("/settings?login=expired");
    expect(await late.go(oldTrip)).toBe("/settings?login=expired");
    // Nothing was disconnected, so either way back in still works.
    expect(kindsOf(await player())).toEqual(["discord", "minecraft"]);
    expect(kindsOf(await discord())).toEqual(["discord", "minecraft"]);
  });
});

describe("signing out everywhere from Discord", () => {
  test("leaves Minecraft's sessions and links, and ends the rest", async () => {
    const browser = await player();
    await connectOther(browser);
    const [one, two] = [await discord(), await discord()];
    const oldLink = world.link("/login");
    const oldTrip = await new Browser(world).startSignIn();
    world.clock += 1;

    expect(await signOut(one)).toBe("all-but-minecraft");
    expect(one.cookies.size).toBe(0);
    expect(two.session()).toBeNull();
    expect(browser.session()).not.toBeNull();

    const late = new Browser(world);
    expect(await late.go(oldTrip)).toBe("/settings?login=expired");
    expect(await late.go(oldLink)).toBe("/settings");
    expect(kindsOf(await discord())).toEqual(["discord", "minecraft"]);
  });

  test("ends everything on an account without a player", async () => {
    const [one, two] = [await discord(), await discord()];
    expect(await signOut(one)).toBe("everywhere");
    expect(two.session()).toBeNull();
  });

  test("pressed again and again, never stops the player removing it", async () => {
    const owner = await player();
    await connectOther(owner);
    const { connections } = owner.rpc();
    const intrude = async () => {
      expect(await signOut(await discord())).toBe("all-but-minecraft");
    };
    await intrude();
    await connections.startUnlink.mutate({ kind: "discord" });
    await intrude();
    const link = world.link("/connect");
    world.clock += 1;
    await intrude();
    expect(await owner.go(link)).toBe("/settings?connect=confirm");
    const shown = await connections.pending.query();
    for (let press = 0; press < 20; press += 1) await intrude();
    expect(await connections.pending.query()).toEqual(shown);
    expect(
      await connections.confirm.mutate({
        previewId: shown?.preview?.id ?? "",
      }),
    ).toEqual({ status: "unlinked", signedIn: true });
    world.clock += 1;
    expect(kindsOf(owner)).toEqual(["minecraft"]);
    expect(kindsOf(await discord())).toEqual(["discord"]);
  });

  test("keeps a proof from Discord in a change begun from Minecraft", async () => {
    const owner = await player();
    await connectOther(owner);
    const { connections } = owner.rpc();
    await connections.startUnlink.mutate({ kind: "discord" });
    expect(await owner.go(await owner.startProof())).toBe(
      "/settings?connect=confirm",
    );
    const shown = await connections.pending.query();
    world.clock += 1;
    expect(await signOut(await discord())).toBe("all-but-minecraft");
    expect(await connections.pending.query()).toEqual(shown);
  });
});

describe("whoever holds the Discord user, without the player", () => {
  test("cannot disturb a removal by starting or cancelling changes", async () => {
    const owner = await player();
    await connectOther(owner);
    const previewId = await startRemoval(owner);
    const intruder = await discord();
    const { connections } = intruder.rpc();
    for (const kind of ["minecraft", "discord"] as const) {
      expect(await connections.startLink.mutate({ kind })).toEqual({
        status: "kind-taken",
      });
      await connections.startUnlink.mutate({ kind });
      expect(await connections.confirm.mutate({ previewId })).toEqual({
        status: "changed",
        signedIn: true,
      });
      await connections.cancel.mutate();
    }
    expect(await owner.rpc().connections.confirm.mutate({ previewId })).toEqual(
      { status: "unlinked", signedIn: true },
    );
  });

  test("can only let the player go, once, which frees them too", async () => {
    const owner = await player();
    await connectOther(owner);
    await startRemoval(owner);
    const intruder = await discord();
    const { connections } = intruder.rpc();
    await connections.startUnlink.mutate({ kind: "minecraft" });
    await intruder.go(await intruder.startProof());
    const view = await connections.pending.query();
    await connections.confirm.mutate({ previewId: view?.preview?.id ?? "" });
    world.clock += 1;
    expect(kindsOf(intruder)).toEqual(["discord"]);
    expect(kindsOf(await player())).toEqual(["minecraft"]);
  });
});

test("signing out with a session that has ended changes nothing and says why", async () => {
  const phone = await player();
  const browser = await player();
  await connectOther(browser);
  expect(await phone.rpc().connections.signOutEverywhere.mutate()).toEqual({
    status: "not-signed-in",
    ended: "linked",
  });
  expect(browser.session()).not.toBeNull();
  expect(await phone.rpc().connections.list.query()).toEqual({
    signedIn: false,
    ended: "linked",
  });
  expect(await signOut(new Browser(world))).toBe("not-signed-in");
});
