import { describe, expect, test, vi } from "vitest";
import { matchRoutes } from "react-router";
import { DiscordGuildIdSchema, RiotMatchIdSchema } from "@scout-for-lol/data";
import { routes } from "#src/router.tsx";
import { REPORT_HELP_DOCS_PATH } from "#src/routes/reports/report-help.ts";
import { comparePath, matchPath } from "#src/lib/compare/compare-paths.ts";
import { matchupPath } from "#src/lib/matchup/matchup-path.ts";
import { serverPath } from "#src/lib/server/server-path.ts";
import { trpcOptions } from "#src/lib/query/trpc-options.ts";

/**
 * Every URL the JSX `<Routes>` tree served must still resolve through the
 * data-router route objects, and unknown URLs must fall through to the catch-all
 * (which redirects to `/`).
 */
const KNOWN_URLS = [
  "/login",
  "/",
  "/manage",
  "/competitions",
  "/reports",
  "/welcome",
  "/installed",
  // The pair pins react-router's optional-segment support (`:conversationId?`)
  // — if an upgrade drops it, these fail before any user hits a blank page.
  "/explore",
  "/explore/1b4e28ba-2fa1-41d2-883f-0016d3cca427",
  "/explore/s/some-share-token",
  "/players",
  "/players/42",
  "/compare/3/7",
  "/live",
  "/live/NA1_5500000777",
  "/servers/1",
  "/players/42/matches/NA1_5000000001",
  "/champions",
  "/champions/103",
  "/champions/103/middle/vs/134",
  "/halls",
  "/halls/1",
  "/challenges",
  "/clash",
  "/challenges/1b4e28ba-2fa1-41d2-883f-0016d3cca427",
  "/challenges/drafts/1b4e28ba-2fa1-41d2-883f-0016d3cca427",
  "/challenge-runs/1b4e28ba-2fa1-41d2-883f-0016d3cca427",
  "/duels/1",
  "/duels/1/events/1b4e28ba-2fa1-41d2-883f-0016d3cca427",
  "/duels/1/events/1b4e28ba-2fa1-41d2-883f-0016d3cca427/standings",
  "/duels/1/series/1b4e28ba-2fa1-41d2-883f-0016d3cca427",
  "/duels/1/head-to-head",
  "/dares",
  "/dares",
  "/dares/42",
  "/dares/settings",
  "/g/1/subscriptions",
  "/g/1/players",
  "/g/1/players/Alias",
  "/g/1/competitions",
  "/g/1/competitions/new",
  "/g/1/competitions/5",
  "/g/1/competitions/5/edit",
  "/g/1/reports",
  "/g/1/reports/help",
  "/g/1/reports/new",
  "/g/1/reports/7",
  "/g/1/reports/7/edit",
  "/g/1/hall-of-fame",
  "/g/1/audit",
  "/g/1/access",
  "/operations/matches",
];

describe("router route matching", () => {
  test.each(KNOWN_URLS)("matches %s to a concrete (non-splat) route", (url) => {
    const matches = matchRoutes(routes, url);
    expect(matches).not.toBeNull();
    const leaf = matches?.at(-1)?.route;
    expect(leaf).toBeDefined();
    expect(leaf?.path).not.toBe("*");
  });

  // The pages link to one another through these helpers, so a link that
  // does not resolve to its page fails here rather than redirecting Home.
  test.each([
    ["matchupPath", matchupPath(103, 134, "middle"), ":opponentChampionId"],
    [
      "serverPath",
      serverPath(DiscordGuildIdSchema.parse("100000000000000051")),
      "servers/:guildId",
    ],
    ["comparePath", comparePath(3, 7), "compare/:leftPlayerId/:rightPlayerId"],
    [
      "matchPath",
      matchPath(3, RiotMatchIdSchema.parse("NA1_5500000101")),
      "players/:playerId/matches/:matchId",
    ],
    ["the live lobby", "/live/NA1_5500000777", "live/:riotMatchId"],
  ])("%s resolves to its page", (_name, url, pattern) => {
    const path = matchRoutes(routes, url)?.at(-1)?.route.path;
    expect(path).toContain(pattern);
  });

  test("the old report help address leaves for the docs", async () => {
    const replace = vi.fn();
    vi.stubGlobal("location", { replace });
    const leaf = matchRoutes(routes, "/g/1/reports/help")?.at(-1)?.route;
    expect(leaf?.path).toBe("reports/help");
    if (typeof leaf?.loader !== "function") throw new TypeError("no loader");
    await Reflect.apply(leaf.loader, undefined, [{}]);
    expect(replace).toHaveBeenCalledWith(REPORT_HELP_DOCS_PATH);
    vi.unstubAllGlobals();
  });

  test("an unknown URL falls through to the catch-all splat", () => {
    const matches = matchRoutes(routes, "/totally-unknown-path");
    expect(matches).not.toBeNull();
    expect(matches?.at(-1)?.route.path).toBe("*");
  });
});

describe("trpc query-key parity", () => {
  test("getPlayer queryOptions produces the canonical tRPC query key", () => {
    // queryKey carries tRPC's `dataTag` brand; widen to `unknown` so the
    // structural `toEqual` compares the runtime shape, not the branded type.
    const queryKey: unknown = trpcOptions.player.getPlayer.queryOptions({
      guildId: "1",
      alias: "a",
    }).queryKey;
    expect(queryKey).toEqual([
      ["player", "getPlayer"],
      { input: { guildId: "1", alias: "a" }, type: "query" },
    ]);
  });
});
