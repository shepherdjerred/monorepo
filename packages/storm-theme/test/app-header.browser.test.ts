import { afterEach, beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import "#src/styles.css";
import "#src/site.css";
import { mountAppHeader } from "#src/chrome/site-chrome.ts";
import { themeCatalog } from "#src/catalog.ts";
import { applySurface } from "#src/surface.ts";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";

const CHRISTMAS = new Date("2026-12-20T20:00:00Z");

function mount(account = ""): HTMLElement {
  document.body.innerHTML = `<div id="storm-theme-root"><div data-storm-account hidden aria-hidden="true">${account}</div><main class="stormSiteMain"><h1>Map</h1></main></div>`;
  const root = document.querySelector<HTMLElement>("#storm-theme-root");
  if (root === null) throw new Error("Missing root");
  return mountAppHeader(root, CHRISTMAS);
}

beforeEach(async () => {
  await page.viewport(1280, 800);
});
afterEach(() => {
  document.body.replaceChildren();
});

test("has the shared menu, but no masthead", async () => {
  const search = mount();
  expect(document.querySelectorAll("#storm-theme-root")).toHaveLength(1);
  expect(document.querySelector(".stormSiteTop")).toBeNull();
  expect(document.body.innerHTML).not.toMatch(/__STORM_|<!-- storm:/u);
  expect(search.closest(".stormSiteNavInner")).not.toBeNull();
  await expect
    .element(page.getByRole("link", { name: "LiveMap" }))
    .toHaveAttribute("aria-current", "page");
  await expect
    .element(page.getByRole("link", { name: "The Storm community" }))
    .toBeVisible();

  await userEvent.click(page.getByRole("button", { name: "Forums menu" }));
  await expect
    .element(page.getByRole("link", { name: "New posts" }))
    .toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect
    .element(page.getByRole("link", { name: "New posts" }))
    .not.toBeInTheDocument();
});

test("keeps an account the adapter has already filled", async () => {
  mount('<a href="https://ts-mc.net/members/1/">Alex</a>');
  await expect.element(page.getByRole("link", { name: "Alex" })).toBeVisible();
  await expect
    .element(page.getByRole("link", { name: "Log in" }))
    .not.toBeInTheDocument();
});

test("opens the menu on a phone", async () => {
  await page.viewport(390, 844);
  mount();
  await userEvent.click(page.getByRole("button", { name: "Open navigation" }));
  const drawer = page.getByRole("dialog");
  await expect.element(drawer).toBeVisible();
  await expect
    .element(drawer.getByRole("link", { name: "Log in" }))
    .toBeVisible();
});

test.each(["light", "dark"] as const)("is accessible in %s", async (mode) => {
  const theme = themeCatalog.themes[0];
  if (theme === undefined) throw new Error("Missing theme");
  applySurface(theme, mode, "livemap", new URL("/storm/", location.href));
  mount();
  await expectAccessible();
});
