import { expect, test } from "vitest";
import { keepsCurrentClient, matchNextPage, nextPageTitle } from "./pages.ts";

test.each([
  ["/", "overview", "Server Stats"],
  ["/events", "events", "Events"],
  ["/events/deep-freeze/2026", "event", "Deep Freeze 2026 · Events"],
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
  "/events/unknown/2026",
  "/events/deep-freeze",
  "/player",
  "/towns/a/b",
  "/towns/%E0%A4%A",
  "/Perks",
])("%s is not a page", (pathname) => {
  expect(matchNextPage(pathname)).toBeNull();
  expect(nextPageTitle(pathname)).toBe("Page Not Found");
});

test.each([
  ["/staff/network", true],
  ["/staff/bounces", true],
  ["/staff/query", true],
  ["/server", false],
])("%s is for staff only: %s", (pathname, staff) => {
  expect(matchNextPage(pathname)?.staff).toBe(staff);
  expect(keepsCurrentClient(pathname)).toBe(false);
});

test("the moderation page keeps the current client", () => {
  expect(keepsCurrentClient("/moderation")).toBe(true);
  expect(keepsCurrentClient("/player/moderation")).toBe(false);
});
