import { describe, expect, test } from "vitest";
import {
  buildPlayerApiUrl,
  buildPlayersApiUrl,
  buildStaffPlayerApiUrl,
  buildStaffPlayerRawUrl,
  buildStaffQueryApiUrl,
} from "./api-urls.ts";
import {
  buildRouteHref,
  DEFAULT_PLAYERS_QUERY,
  getRoutePageTitle,
  parseRoute,
  playerProfilePath,
} from "./router.ts";
import { DEFAULT_STAFF_QUERY_FILTERS } from "./router-staff-query.ts";
import { formatDocumentTitle } from "@shepherdjerred/storm-stats/shared/routes.ts";

describe("client router and API URL builders", () => {
  test("the private connection tab URL contains no visit or report selector", () => {
    const tab = playerProfilePath("Sky", "connection");
    expect(tab).toBe("/player/Sky?tab=connection");
    expect(
      buildRouteHref(
        parseRoute("/player/Sky", "?tab=connection&session=ignored"),
      ),
    ).toBe(tab);
  });
  test("preserves shared overview filters without changing the default route", () => {
    const search = "?range=30d&platform=bedrock";
    const overview = parseRoute("/", search);
    expect(overview).toEqual({ kind: "overview", search });
    expect(buildRouteHref(overview)).toBe("/" + search);
  });
  test("preserves shared leaderboard searches, pages and match links", () => {
    const search =
      "?tab=arena&board=survival&player=Ari&group=settlement&page=2";
    expect(buildRouteHref(parseRoute("/minigames", search))).toBe(
      "/minigames" + search,
    );
    expect(buildRouteHref(parseRoute("/minigames", "?match=match-12"))).toBe(
      "/minigames?match=match-12",
    );
    expect(buildRouteHref(parseRoute("/minigames", "?match=../invalid"))).toBe(
      "/minigames",
    );
  });
  test("shares the exact pinned server sample and rejects malformed pins", () => {
    const at = "2026-11-21T12:34:56.789Z";
    const search = `?window=7d&at=${encodeURIComponent(at)}`;
    const route = parseRoute("/server", search);
    expect(route).toEqual({ kind: "server", window: "7d", at });
    expect(buildRouteHref(route)).toBe(`/server${search}`);
    expect(parseRoute("/server", "?at=invalid")).toEqual({
      kind: "server",
      window: "24h",
    });
  });

  test("parses public, player profile, staff, and fallback routes", () => {
    expect(parseRoute("/")).toEqual({ kind: "overview" });
    const filters = "?section=retention&range=30d&platform=bedrock";
    expect(buildRouteHref(parseRoute("/explore", filters))).toBe(
      "/explore" + filters,
    );
    expect(parseRoute("/activity")).toEqual({ kind: "activity" });
    expect(parseRoute("/pvp")).toEqual({ kind: "pvp" });
    expect(parseRoute("/progression")).toEqual({
      kind: "progression",
      tab: "advancements",
    });
    expect(parseRoute("/progression", "?tab=shards")).toEqual({
      kind: "progression",
      tab: "shards",
    });
    expect(parseRoute("/progression", "?tab=seasonal")).toEqual({
      kind: "progression",
      tab: "seasonal",
    });
    expect(parseRoute("/progression", "?tab=unknown")).toEqual({
      kind: "progression",
      tab: "advancements",
    });
    expect(parseRoute("/economy")).toEqual({
      kind: "economy",
      tab: "market",
    });
    expect(parseRoute("/economy", "?tab=creative")).toEqual({
      kind: "economy",
      tab: "creative",
    });
    expect(parseRoute("/minigames")).toEqual({
      kind: "minigames",
      tab: "rwf",
    });
    expect(parseRoute("/minigames", "?tab=bots")).toEqual({
      kind: "minigames",
      tab: "bots",
    });
    expect(parseRoute("/gameplay")).toEqual({
      kind: "minigames",
      tab: "rwf",
    });
    expect(parseRoute("/gameplay", "?tab=arena")).toEqual({
      kind: "minigames",
      tab: "arena",
    });
    expect(parseRoute("/constructor")).toEqual({
      kind: "not-found",
      pathname: "/constructor",
    });
    expect(parseRoute("/__proto__")).toEqual({
      kind: "not-found",
      pathname: "/__proto__",
    });
    expect(parseRoute("/staff/__proto__")).toEqual({
      kind: "not-found",
      pathname: "/staff/__proto__",
    });
    expect(parseRoute("/staff/toString")).toEqual({
      kind: "not-found",
      pathname: "/staff/toString",
    });
    expect(parseRoute("/server")).toEqual({
      kind: "server",
      window: "24h",
    });
    expect(parseRoute("/server", "?window=7d")).toEqual({
      kind: "server",
      window: "7d",
    });
    expect(parseRoute("/server", "?window=invalid")).toEqual({
      kind: "server",
      window: "24h",
    });
    expect(parseRoute("/staff/network")).toEqual({ kind: "staff-network" });
    expect(parseRoute("/staff/bounces")).toEqual({ kind: "staff-bounces" });

    expect(parseRoute("/player/StormBuilder")).toEqual({
      kind: "player",
      id: "StormBuilder",
      tab: "overview",
    });
    expect(parseRoute("/player/StormBuilder", "?tab=minigames")).toEqual({
      kind: "player",
      id: "StormBuilder",
      tab: "minigames",
    });
    expect(parseRoute("/player/StormBuilder", "?tab=nope")).toEqual({
      kind: "player",
      id: "StormBuilder",
      tab: "overview",
    });
    expect(parseRoute("/player/069a79f4-44e9-4726-a5be-fca90e38aaf5")).toEqual({
      kind: "player",
      id: "069a79f4-44e9-4726-a5be-fca90e38aaf5",
      tab: "overview",
    });
    expect(parseRoute("/player/%2EFloodgate_User")).toEqual({
      kind: "player",
      id: ".Floodgate_User",
      tab: "overview",
    });

    expect(parseRoute("/unknown/deep/path")).toEqual({
      kind: "not-found",
      pathname: "/unknown/deep/path",
    });
  });

  test("parses and round-trips players directory query parameters", () => {
    const parsed = parseRoute(
      "/players",
      "?q=Jerred&group=regular&platform=java&sort=crystals&dir=asc&page=3&pageSize=50",
    );
    expect(parsed).toEqual({
      kind: "players",
      query: {
        q: "Jerred",
        group: "regular",
        platform: "java",
        sort: "crystals",
        dir: "asc",
        page: 3,
        pageSize: 50,
      },
    });

    if (parsed.kind === "players") {
      expect(buildRouteHref(parsed)).toBe(
        "/players?q=Jerred&group=regular&platform=java&sort=crystals&dir=asc&page=3&pageSize=50",
      );
      expect(buildPlayersApiUrl(parsed.query)).toBe(
        "/api/v1/players?q=Jerred&group=regular&platform=java&sort=crystals&dir=asc&page=3&pageSize=50",
      );
    }

    expect(
      buildRouteHref({ kind: "players", query: DEFAULT_PLAYERS_QUERY }),
    ).toBe("/players");
  });
});

describe("staff filters, domain hrefs, and titles", () => {
  test("parses and builds staff query builder filters", () => {
    const parsed = parseRoute(
      "/staff/query",
      "?registeredAfter=2026-01-01&minPlaytimeHours=10&activityGroups=regular,active&platform=bedrock&town=Altaria&countryCode=us&hasBounce=true",
    );
    expect(parsed).toEqual({
      kind: "staff-query",
      filters: {
        ...DEFAULT_STAFF_QUERY_FILTERS,
        registeredAfter: "2026-01-01",
        minPlaytimeHours: "10",
        activityGroups: ["regular", "active"],
        platform: "bedrock",
        town: "Altaria",
        countryCode: "US",
        hasBounce: true,
      },
    });

    if (parsed.kind === "staff-query") {
      const apiUrl = buildStaffQueryApiUrl(parsed.filters);
      const urlObj = new URL(apiUrl, "http://localhost");
      expect(urlObj.pathname).toBe("/api/staff/query");
      expect(Object.fromEntries(urlObj.searchParams.entries())).toEqual({
        registeredAfter: "2026-01-01",
        minPlaytimeHours: "10",
        town: "Altaria",
        countryCode: "US",
        activityGroups: "regular,active",
        platform: "bedrock",
        hasBounce: "true",
      });
    }

    expect(buildStaffQueryApiUrl(DEFAULT_STAFF_QUERY_FILTERS)).toBe(
      "/api/staff/query",
    );
  });

  test("round-trips domain tab and server window hrefs and titles", () => {
    expect(buildRouteHref({ kind: "progression", tab: "advancements" })).toBe(
      "/progression",
    );
    expect(buildRouteHref({ kind: "progression", tab: "skills" })).toBe(
      "/progression?tab=skills",
    );
    expect(buildRouteHref({ kind: "progression", tab: "seasonal" })).toBe(
      "/progression?tab=seasonal",
    );
    expect(buildRouteHref({ kind: "economy", tab: "market" })).toBe("/economy");
    expect(buildRouteHref({ kind: "economy", tab: "towns" })).toBe(
      "/economy?tab=towns",
    );
    expect(buildRouteHref({ kind: "minigames", tab: "rwf" })).toBe(
      "/minigames",
    );
    expect(buildRouteHref({ kind: "minigames", tab: "arena" })).toBe(
      "/minigames?tab=arena",
    );
    expect(buildRouteHref({ kind: "server", window: "24h" })).toBe("/server");
    expect(buildRouteHref({ kind: "server", window: "30d" })).toBe(
      "/server?window=30d",
    );
    expect(
      buildRouteHref({ kind: "player", id: "Jerred", tab: "overview" }),
    ).toBe("/player/Jerred");
    expect(
      buildRouteHref({ kind: "player", id: "Jerred", tab: "survival" }),
    ).toBe("/player/Jerred?tab=survival");

    expect(getRoutePageTitle({ kind: "progression", tab: "skills" })).toBe(
      "Progression & Skills",
    );
    expect(getRoutePageTitle({ kind: "economy", tab: "market" })).toBe(
      "Economy & Towns",
    );
    expect(getRoutePageTitle({ kind: "minigames", tab: "rwf" })).toBe(
      "Minigames",
    );
    expect(getRoutePageTitle({ kind: "server", window: "24h" })).toBe(
      "Server Health",
    );
    expect(getRoutePageTitle({ kind: "overview" })).toBe("Server Stats");
    expect(
      getRoutePageTitle({ kind: "players", query: DEFAULT_PLAYERS_QUERY }),
    ).toBe("Player Directory");
    expect(getRoutePageTitle({ kind: "not-found", pathname: "/x" })).toBe(
      "Page Not Found",
    );
  });

  test("formats document titles and encodes player endpoint paths", () => {
    expect(
      formatDocumentTitle(
        getRoutePageTitle({ kind: "player", id: "Jerred", tab: "overview" }),
      ),
    ).toBe("Jerred · Player Stats | The Storm");
    expect(playerProfilePath("Name With Spaces")).toBe(
      "/player/Name%20With%20Spaces",
    );
    expect(playerProfilePath("Name With Spaces", "economy")).toBe(
      "/player/Name%20With%20Spaces?tab=economy",
    );
    expect(playerProfilePath("Name With Spaces", "overview")).toBe(
      "/player/Name%20With%20Spaces",
    );
    expect(playerProfilePath("Name With Spaces", "bogus")).toBe(
      "/player/Name%20With%20Spaces",
    );
    expect(buildPlayerApiUrl("Jerred")).toBe("/api/v1/players/Jerred");
    expect(buildStaffPlayerApiUrl("Jerred")).toBe("/api/staff/players/Jerred");
    expect(buildStaffPlayerRawUrl("Jerred")).toBe(
      "/api/staff/players/Jerred/raw",
    );
  });
});
