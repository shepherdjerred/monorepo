import { expect, test } from "vitest";
import { keepsCurrentClient, matchNextPage, nextPageTitle } from "./pages.ts";

test.each([
  ["/", "overview", "Server Stats"],
  ["/events", "events", "Events"],
  ["/events/deep-freeze/2026", "event", "Deep freeze 2026 · Events"],
  ["/perks/mining", "perk", "Mining · Perks"],
  ["/towns/Example%20Town", "town", "Example Town · Towns"],
  ["/items/oak_log", "item", "Oak log · Item prices"],
  ["/player/Sample", "player", "Sample · Player Stats"],
  ["/worlds/creative", "world", "Creative · Worlds"],
  ["/server/", "server", "Server and trends"],
])("%s is the %s page", (pathname, id, title) => {
  expect(matchNextPage(pathname)).toMatchObject({ id, title });
  expect(nextPageTitle(pathname)).toBe(title);
});

test.each([
  "/perks/unknown",
  "/worlds/unknown",
  "/items/Not-An-Item",
  "/events/deep-freeze/later",
  "/events/deep-freeze",
  "/player",
  "/towns/a/b",
  "/towns/%E0%A4%A",
  "/Perks",
])("%s is not a page", (pathname) => {
  expect(matchNextPage(pathname)).toBeNull();
  expect(nextPageTitle(pathname)).toBe("Page Not Found");
});

test("staff pages and the moderation page keep the current client", () => {
  expect(keepsCurrentClient("/staff/network")).toBe(true);
  expect(keepsCurrentClient("/moderation")).toBe(true);
  expect(keepsCurrentClient("/staffroom")).toBe(false);
  expect(keepsCurrentClient("/player/staff")).toBe(false);
});
