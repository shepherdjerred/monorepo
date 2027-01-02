import { describe, expect, test } from "vitest";
import { adventureSections } from "@shepherdjerred/storm-stats/next/adventure/sections.ts";
import { economySections } from "@shepherdjerred/storm-stats/next/economy/sections.ts";
import { gamesSections } from "@shepherdjerred/storm-stats/next/games/sections.ts";
import { profileSections } from "@shepherdjerred/storm-stats/next/players/sections.ts";
import { serverSections } from "@shepherdjerred/storm-stats/next/server/sections.ts";
import { matchNextPage } from "./shared/next/pages.ts";
import {
  OLD_PAGES,
  OLD_PROFILE_TABS,
  newAddress,
  serverRedirect,
} from "./shared/next/redirects.ts";

const SITE = "https://stats.example";

function parts(href: string) {
  const { pathname, search, hash } = new URL(href, SITE);
  return { pathname, search, hash: hash.slice(1) };
}

const clientRedirect = (href: string) => newAddress(parts(href));

const REDIRECTS = [
  ["/activity", "/server#activity"],
  ["/activity?days=30", "/server?days=30#activity"],
  ["/activity/", "/server#activity"],
  ["/explore?metric=joins", "/server?metric=joins#activity"],
  ["/pvp", "/adventure#mobs"],
  ["/progression", "/adventure#unlocks"],
  ["/progression?tab=advancements", "/adventure#unlocks"],
  ["/progression?tab=skills", "/perks"],
  ["/progression?tab=shards", "/adventure#shards"],
  ["/progression?tab=quests", "/adventure#quests"],
  ["/progression?tab=seasonal", "/events"],
  ["/economy?tab=market", "/economy#market"],
  ["/economy?tab=balances", "/economy#holders"],
  ["/economy?tab=ledger", "/economy#flows"],
  ["/economy?tab=towns", "/towns"],
  ["/economy?tab=creative", "/worlds/creative"],
  ["/economy?tab=unknown", "/economy"],
  ["/minigames", "/games"],
  ["/minigames?tab=rwf&match=12", "/games?match=12#search-and-destroy"],
  ["/minigames?tab=bots", "/games#bots"],
  ["/minigames?tab=arena", "/games#colosseum"],
  ["/minigames?tab=duels", "/games#duels"],
  ["/gameplay?tab=arena", "/games#colosseum"],
  ["/player/Sample?tab=overview", "/player/Sample"],
  ["/player/Sample?tab=progression", "/player/Sample#progress"],
  ["/player/Sample?tab=survival", "/player/Sample#survival"],
  ["/player/Sample?tab=combat", "/player/Sample#fighting"],
  ["/player/Sample?tab=economy", "/player/Sample#trade"],
  ["/player/Sample?tab=minigames", "/player/Sample#games"],
] as const;

const KEPT = [
  "/",
  "/players?q=sam",
  "/leaderboards",
  "/economy",
  "/server",
  // The LiveMap links to profiles by id.
  "/player/57040000-0000-4000-8000-000000000002",
  "/player/Sample?tab=history",
  "/player/Sample?tab=compare&with=Other",
  "/player/Sample?tab=constructor",
  "/constructor",
  "/__proto__",
  "/player/%E0%A4%A",
] as const;

describe("old addresses", () => {
  test.each(REDIRECTS)("%s moves to %s on both sides", (from, to) => {
    expect(serverRedirect(parts(from))).toBe(to);
    expect(clientRedirect(from)).toBe(to);
  });

  test.each(KEPT)("%s is unchanged", (address) => {
    expect(serverRedirect(parts(address))).toBeNull();
    expect(clientRedirect(address)).toBeNull();
  });

  test("a chosen health window opens the health section, in the client", () => {
    expect(serverRedirect(parts("/server?window=7d"))).toBeNull();
    expect(clientRedirect("/server?window=7d")).toBe(
      "/server?window=7d#health",
    );
    expect(clientRedirect("/server?window=7d#activity")).toBeNull();
  });

  test("a server never redirects an address to itself", () => {
    for (const from of [
      ...REDIRECTS.map(([address]) => address),
      "/server?at=2026-12-01T10:00:00Z",
      "/server/?window=7d",
    ]) {
      const target = serverRedirect(parts(from));
      if (target === null) continue;
      const { pathname, search } = parts(target);
      expect(serverRedirect({ pathname, search }), from).toBeNull();
      expect(clientRedirect(target), from).toBeNull();
    }
  });

  test("every target is a page, and every fragment one of its sections", () => {
    const sections = new Map<string, readonly { readonly id: string }[]>([
      ["/adventure", adventureSections],
      ["/economy", economySections],
      ["/games", gamesSections],
      ["/player/Sample", profileSections],
      ["/server", serverSections],
    ]);
    const targets = [
      ...Object.values(OLD_PAGES).flatMap((page) => [
        page.default,
        ...Object.values(page.tabs ?? {}),
      ]),
      ...Object.values(OLD_PROFILE_TABS).map((hash) => `/player/Sample${hash}`),
      "/server#health",
    ];
    for (const target of targets) {
      const { pathname, hash } = parts(target);
      expect(matchNextPage(pathname), target).not.toBeNull();
      if (hash !== "")
        expect(
          sections.get(pathname)?.map(({ id }) => id),
          target,
        ).toContain(hash);
    }
  });
});
