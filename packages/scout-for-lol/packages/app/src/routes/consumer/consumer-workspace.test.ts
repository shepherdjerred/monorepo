import { DiscordGuildIdSchema } from "@scout-for-lol/data";
import { describe, expect, test } from "vitest";
import {
  currentNavigationTarget,
  GUILD_NAVIGATION_ITEMS,
  guildWorkspacePath,
  navigationGroups,
  resolveGuildWorkspaceLanding,
  visibleGuildNavigationItems,
} from "#src/lib/routes/app-navigation.ts";

const RIFT = DiscordGuildIdSchema.parse("1337623164146155593");

function canReadCustoms(permission: {
  resource: string;
  action: string;
}): boolean {
  return permission.resource === "customs";
}

function canReadReports(permission: {
  resource: string;
  action: string;
}): boolean {
  return permission.resource === "reports";
}

function canReadCustomsAndSubscriptions(permission: {
  resource: string;
  action: string;
}): boolean {
  return (
    permission.resource === "customs" || permission.resource === "subscriptions"
  );
}

const NOTHING = {
  exploreAvailable: false,
  profilesAvailable: false,
  challengesAvailable: false,
  clashAvailable: false,
  sharesNoServer: false,
  servers: [],
};
const EVERYTHING = {
  exploreAvailable: true,
  profilesAvailable: true,
  challengesAvailable: true,
  clashAvailable: true,
  sharesNoServer: false,
  servers: [],
};

function labels(input: Parameters<typeof navigationGroups>[0]) {
  return navigationGroups(input).map((group) => [
    group.label,
    group.items.map((item) => item.label),
  ]);
}

describe("app menu", () => {
  test("groups every page in the approved order", () => {
    expect(labels(EVERYTHING)).toEqual([
      [
        "You",
        ["Home", "Explore", "Friends", "Competitions", "Reports", "Challenges"],
      ],
      ["League", ["Champions", "Clash"]],
      ["Servers", ["Add a server"]],
    ]);
  });

  test.each([
    {
      name: "Challenges and Clash off, as in production",
      input: {
        ...EVERYTHING,
        challengesAvailable: false,
        clashAvailable: false,
      },
      you: ["Home", "Explore", "Friends", "Competitions", "Reports"],
      league: ["Champions"],
    },
    {
      name: "no shared server, let in anyway",
      input: { ...EVERYTHING, clashAvailable: false, sharesNoServer: true },
      you: ["Home", "Explore", "Friends", "Challenges"],
      league: ["Champions"],
    },
    {
      name: "only Explore",
      input: { ...NOTHING, exploreAvailable: true },
      you: ["Home", "Explore", "Competitions", "Reports"],
      league: undefined,
    },
    {
      name: "only player profiles",
      input: { ...NOTHING, profilesAvailable: true },
      you: ["Home", "Friends", "Competitions", "Reports"],
      league: ["Champions"],
    },
    {
      name: "only Challenges",
      input: { ...NOTHING, challengesAvailable: true },
      you: ["Home", "Competitions", "Reports", "Challenges"],
      league: undefined,
    },
    {
      name: "only Clash",
      input: { ...NOTHING, clashAvailable: true },
      you: ["Home", "Competitions", "Reports"],
      league: ["Clash"],
    },
    {
      name: "nothing available",
      input: NOTHING,
      you: ["Home", "Competitions", "Reports"],
      league: undefined,
    },
  ])("shows only enabled member features: $name", ({ input, you, league }) => {
    expect(labels(input)).toEqual([
      ["You", you],
      ...(league === undefined ? [] : [["League", league]]),
      ["Servers", ["Add a server"]],
    ]);
  });

  test("Friends opens the people list and servers open their own page", () => {
    const groups = navigationGroups({
      ...EVERYTHING,
      servers: [{ id: RIFT, name: "Rift Study Group" }],
    });
    expect(groups[0]?.items).toContainEqual({
      label: "Friends",
      to: "/players",
    });
    expect(groups[2]?.items).toEqual([
      { label: "Rift Study Group", to: `/servers/${RIFT}` },
      { label: "Add a server", to: "/manage" },
    ]);
  });
});

describe("the current menu entry", () => {
  test.each([
    ["/", "/"],
    ["/explore", "/explore"],
    ["/explore/abc-123", "/explore"],
    ["/players/42/matches/NA1_1", "/players"],
    ["/competitions", "/competitions"],
    ["/reports", "/reports"],
    ["/challenge-runs/abc", "/challenges"],
    ["/champions/103", "/champions"],
    ["/clash", "/clash"],
    ["/manage", "/manage"],
    [`/servers/${RIFT}`, `/servers/${RIFT}`],
    [`/g/${RIFT}/competitions/5`, `/servers/${RIFT}`],
    [`/halls/${RIFT}`, `/servers/${RIFT}`],
    [`/duels/${RIFT}/head-to-head`, `/servers/${RIFT}`],
    ["/settings", undefined],
    ["/playersx", undefined],
  ])("%s belongs to %s", (pathname, expected) => {
    expect(currentNavigationTarget({ pathname, search: "" })).toBe(expected);
  });

  test("Dares opened from a server belongs to that server", () => {
    expect(
      currentNavigationTarget({
        pathname: "/dares",
        search: `?server=${RIFT}`,
      }),
    ).toBe(`/servers/${RIFT}`);
    expect(
      currentNavigationTarget({ pathname: "/dares", search: "" }),
    ).toBeUndefined();
  });
});

describe("guild navigation", () => {
  test("keeps the permission-filtered server sections in product order", () => {
    expect(GUILD_NAVIGATION_ITEMS.map((item) => item.label)).toEqual([
      "Customs",
      "Manage server",
      "Players",
      "Competitions",
      "Reports",
      "Hall settings",
      "History",
      "Access",
    ]);
  });

  test("shows only sections the member can read", () => {
    expect(
      visibleGuildNavigationItems(
        (permission) =>
          permission.resource === "reports" || permission.resource === "roles",
      ).map((item) => item.label),
    ).toEqual(["Reports", "Access"]);
  });

  test("shows beta customs only when the guild policy is enabled", () => {
    expect(
      visibleGuildNavigationItems(canReadCustoms).map((item) => item.label),
    ).toEqual([]);
    expect(
      visibleGuildNavigationItems(canReadCustoms, true).map(
        (item) => item.label,
      ),
    ).toEqual(["Customs"]);
  });

  test("shows Hall settings only with the feature and both report permissions", () => {
    expect(
      visibleGuildNavigationItems(canReadReports, false, true).map(
        (item) => item.label,
      ),
    ).toEqual(["Reports", "Hall settings"]);
    expect(
      visibleGuildNavigationItems(
        (permission) =>
          permission.resource === "reports" && permission.action === "read",
        false,
        true,
      ).map((item) => item.label),
    ).toEqual(["Reports"]);
  });

  test("selecting a server targets its permission-aware index route", () => {
    expect(
      guildWorkspacePath(DiscordGuildIdSchema.parse("810014215985566547")),
    ).toBe("/g/810014215985566547");
  });

  test("lands on the first enabled server section", () => {
    expect(resolveGuildWorkspaceLanding(canReadCustomsAndSubscriptions)).toBe(
      "subscriptions",
    );
    expect(
      resolveGuildWorkspaceLanding(canReadCustomsAndSubscriptions, true),
    ).toBe("customs");
    expect(resolveGuildWorkspaceLanding(canReadCustoms)).toBeUndefined();
  });
});
