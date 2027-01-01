import { afterEach, beforeEach, expect, test } from "vitest";
import pageHtml from "#page/page.html?raw";
import { renderAccountChrome } from "#account/next/frame/account-chrome.ts";
import {
  Browser,
  PLAYER,
  TIME,
  World,
  builtClient,
} from "#account/server/test-world.ts";

const OTHER = "22222222-2222-4222-8222-222222222222";
const root = builtClient({
  "index.html": '<link rel="stylesheet" href="/assets/current.css">',
  "page.html": renderAccountChrome(pageHtml, new Date("2026-07-15T12:00:00Z")),
});
let world: World;

beforeEach(() => {
  world = new World(root);
  world.redesigned = true;
  for (const [id, playerName] of [
    [PLAYER, "TestPlayer"],
    [OTHER, "<b>Other</b>"],
  ] as const)
    world.store.replaceSnapshot(id, { version: 1, playerName, settings: {} });
});
afterEach(() => {
  world.store.close();
});

async function textOf(answer: Promise<Response>): Promise<string> {
  const response = await answer;
  return response.text();
}

function saved(name: string, value: unknown): [string, string] {
  return [name, encodeURIComponent(JSON.stringify(value))];
}
const choice = (appearance: string, theme: string) => ({
  version: 1,
  appearance,
  theme,
  effects: true,
});

/** The saved appearance as the page applies it. */
async function lookOf(...cookies: [string, string][]) {
  const browser = new Browser(world);
  for (const [name, value] of cookies) browser.cookies.set(name, value);
  const text = await textOf(browser.send("/code"));
  return {
    theme: /<html[^>]* data-storm-theme="(?<id>[^"]*)"/u.exec(text)?.groups?.[
      "id"
    ],
    mode: /<html[^>]* data-storm-appearance="(?<id>[^"]*)"/u.exec(text)
      ?.groups?.["id"],
    logos: new Set(text.match(/\/storm\/logos\/[^"]*/gu)),
  };
}

test("every page has the look the flag asks for, and no script", async () => {
  const browser = new Browser(world);
  await browser.go(world.link("/login"));
  const paths = ["/code", "/connect/code", world.link("/login", OTHER)];
  for (const path of paths) {
    const text = await textOf(browser.send(path));
    expect(text).toContain("stormSiteHeader");
    expect(text).not.toMatch(/<script|modulepreload|__PAGE|<!-- account/u);
  }
  world.redesigned = false;
  for (const path of paths) {
    const text = await textOf(browser.send(path));
    expect(text).toContain('href="/assets/current.css"');
    expect(text).not.toContain("stormSiteHeader");
  }
});

test("a player's name is text", async () => {
  const browser = new Browser(world);
  await browser.go(world.link("/login"));
  const text = await textOf(browser.send(world.link("/login", OTHER)));
  expect(text).toContain("Sign in as &lt;b&gt;Other&lt;/b&gt;?");
  expect(text).not.toContain("<b>Other");
});

test("connected accounts are linked only while they are on", async () => {
  const browser = new Browser(world);
  expect(await textOf(browser.send("/code"))).toContain('href="/accounts"');
  world.flag = false;
  expect(await textOf(browser.send("/code"))).not.toContain("/accounts");
});

test("the saved appearance is applied, this site's before the forum's", async () => {
  const here = saved("storm_local_preferences", choice("dark", "halloween"));
  const forum = saved("storm_preferences", choice("light", "easter"));
  expect(await lookOf(here, forum)).toEqual({
    theme: "halloween",
    mode: "dark",
    logos: new Set(["/storm/logos/halloween-dark.svg"]),
  });
  expect(await lookOf(forum)).toMatchObject({ theme: "easter", mode: "light" });
});

test("without a usable choice the calendar decides, not the build", async () => {
  // TIME is in mid-January, and the page was built in July.
  expect(new Date(TIME * 1000).getUTCMonth()).toBe(0);
  const calendar = { theme: "newyear", mode: "system" };
  expect(await lookOf()).toMatchObject(calendar);
  expect(
    await lookOf(
      saved("storm_local_preferences", choice("dark", '"><script>')),
    ),
  ).toMatchObject(calendar);
  expect(await lookOf(["storm_local_preferences", "%"])).toMatchObject(
    calendar,
  );
});
