import { DiscordGuildIdSchema } from "@scout-for-lol/data";
import { describe, expect, test } from "vitest";
import {
  consumerNavigationItems,
  GUILD_NAVIGATION_ITEMS,
  guildWorkspacePath,
  resolveManageScoutTarget,
  resolveGuildWorkspaceLanding,
  resolveHallTo,
  visibleGuildNavigationItems,
} from "#src/lib/routes/app-navigation.ts";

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

describe("consumer navigation", () => {
  test.each([
    {
      exploreAvailable: true,
      profilesAvailable: true,
      challengesAvailable: true,
      clashAvailable: true,
      daresAvailable: true,
      expected: [
        "Home",
        "Explore",
        "Players",
        "Champions",
        "Challenges",
        "Clash",
        "Dares",
      ],
    },
    {
      exploreAvailable: true,
      profilesAvailable: true,
      challengesAvailable: true,
      daresAvailable: true,
      expected: [
        "Home",
        "Explore",
        "Players",
        "Champions",
        "Challenges",
        "Dares",
      ],
    },
    {
      exploreAvailable: true,
      profilesAvailable: false,
      challengesAvailable: false,
      daresAvailable: false,
      expected: ["Explore"],
    },
    {
      exploreAvailable: false,
      profilesAvailable: true,
      challengesAvailable: false,
      daresAvailable: false,
      expected: ["Home", "Players", "Champions"],
    },
    {
      exploreAvailable: false,
      profilesAvailable: false,
      challengesAvailable: true,
      daresAvailable: true,
      expected: ["Challenges", "Dares"],
    },
    {
      exploreAvailable: false,
      profilesAvailable: false,
      challengesAvailable: false,
      daresAvailable: false,
      hallAvailable: true,
      expected: ["Hall of Fame"],
    },
    {
      exploreAvailable: true,
      profilesAvailable: true,
      challengesAvailable: true,
      daresAvailable: true,
      hallAvailable: true,
      expected: [
        "Home",
        "Explore",
        "Players",
        "Champions",
        "Hall of Fame",
        "Challenges",
        "Dares",
      ],
    },
    {
      exploreAvailable: false,
      profilesAvailable: false,
      challengesAvailable: false,
      daresAvailable: false,
      expected: [],
    },
  ])("shows only enabled member features", (input) => {
    expect(consumerNavigationItems(input).map((item) => item.label)).toEqual([
      ...input.expected,
      "Help and feedback",
    ]);
  });

  test("links Hall of Fame to custom path or /halls", () => {
    expect(
      consumerNavigationItems({
        exploreAvailable: false,
        profilesAvailable: false,
        challengesAvailable: false,
        daresAvailable: false,
        hallAvailable: true,
      }),
    ).toEqual([
      { label: "Hall of Fame", to: "/halls" },
      { label: "Help and feedback", to: "/feedback" },
    ]);

    expect(
      consumerNavigationItems({
        exploreAvailable: false,
        profilesAvailable: false,
        challengesAvailable: false,
        daresAvailable: false,
        hallAvailable: true,
        hallTo: "/halls/123",
      }),
    ).toEqual([
      { label: "Hall of Fame", to: "/halls/123" },
      { label: "Help and feedback", to: "/feedback" },
    ]);
  });

  test("resolves Hall of Fame path based on active guild and guild count", () => {
    expect(
      resolveHallTo({ id: "guild-active" }, [{ id: "g1" }, { id: "g2" }]),
    ).toBe("/halls/guild-active");
    expect(resolveHallTo(undefined, [{ id: "solo-guild" }])).toBe(
      "/halls/solo-guild",
    );
    expect(resolveHallTo(undefined, [{ id: "g1" }, { id: "g2" }])).toBe(
      "/halls",
    );
    expect(resolveHallTo(undefined, [])).toBe("/halls");
  });
});

describe("guild navigation", () => {
  test("keeps the permission-filtered server sections in product order", () => {
    expect(GUILD_NAVIGATION_ITEMS.map((item) => item.label)).toEqual([
      "Customs",
      "Subscriptions",
      "Players",
      "Competitions",
      "Reports",
      "Hall settings",
      "Audit",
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

  test("uses a direct Manage Scout target for zero or one server", () => {
    expect(resolveManageScoutTarget([])).toBe("/manage");
    expect(resolveManageScoutTarget([{ id: "810014215985566547" }])).toBe(
      "/g/810014215985566547",
    );
    expect(
      resolveManageScoutTarget([{ id: "one" }, { id: "two" }]),
    ).toBeUndefined();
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
