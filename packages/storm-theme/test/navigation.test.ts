import { describe, expect, test } from "vitest";
import {
  NavigationSchema,
  renderSiteNavigation,
  stormNavigation,
} from "#src/navigation.ts";
import navigation from "#data/navigation.json";
import docsMenus from "./fixtures/navigation-docs-menus.json";
import docsPlain from "./fixtures/navigation-docs-plain.json";
import statsMenus from "./fixtures/navigation-stats-menus.json";
import statsPlain from "./fixtures/navigation-stats-plain.json";

const renderStatsSections = (
  sections: { id: string; title: string; href: string }[],
) =>
  renderSiteNavigation({
    surface: "stats",
    forum: "https://ts-mc.net",
    forumMenus: false,
    sections,
  });

const hrefs = (html: string) =>
  [...html.matchAll(/<a [^>]*href="([^"]+)"/g)].map((match) => match[1]);

describe("shared Storm navigation", () => {
  test("keeps the forum's tab order", () => {
    expect(stormNavigation.tabs.map((tab) => tab.title)).toEqual([
      "Home",
      "LiveMap",
      "Docs",
      "Stats",
      "Forums",
      "What's new",
      "Members",
    ]);
  });

  test("rejects duplicate ids and missing surface owners", () => {
    const [first, ...rest] = navigation.tabs;
    expect(
      NavigationSchema.safeParse({ ...navigation, tabs: [first, first] })
        .success,
    ).toBe(false);
    expect(
      NavigationSchema.safeParse({
        ...navigation,
        tabs: rest.filter((tab) => tab.id !== "stormStats"),
      }).success,
    ).toBe(false);
  });

  test("renders the current surface as the current page", () => {
    const { tabs, drawer } = renderSiteNavigation({
      surface: "stats",
      forum: "https://ts-mc.net",
      forumMenus: true,
    });
    for (const html of [tabs, drawer]) {
      expect(html).toContain('<a href="/" aria-current="page">Stats</a>');
      expect(html.match(/aria-current/g)).toHaveLength(1);
      expect(html).toContain('<a href="https://docs.ts-mc.net">Docs</a>');
      expect(html).toContain('<a href="https://ts-mc.net/">Home</a>');
    }
    expect(hrefs(tabs).slice(0, 5)).toEqual([
      "https://ts-mc.net/",
      "https://livemap.ts-mc.net",
      "https://docs.ts-mc.net",
      "/",
      "https://ts-mc.net/forums/",
    ]);
  });

  test("splits menu tabs into a link and a menu button", () => {
    const { tabs, drawer } = renderSiteNavigation({
      surface: "docs",
      forum: "https://ts-mc.net",
      forumMenus: true,
    });
    expect(tabs).toContain(
      '<a href="https://ts-mc.net/forums/">Forums</a><button type="button" class="stormSiteNavToggle" aria-expanded="false" aria-controls="storm-nav-forums" aria-label="Forums menu">',
    );
    expect(tabs).toContain(
      '<div class="stormNavMenu" id="storm-nav-forums" hidden><a href="https://ts-mc.net/whats-new/posts/">New posts</a><a href="https://ts-mc.net/search/?type=post">Search forums</a></div>',
    );
    expect(tabs).toContain('aria-controls="storm-nav-more">More');
    expect(drawer).toContain(
      'aria-controls="storm-drawer-members" aria-label="Members menu"',
    );
    expect(drawer).not.toContain("storm-nav-more");
    expect(tabs).toContain(">What&#39;s new</a>");
  });

  test("omits the forum's menus while the forum is not live", () => {
    const { tabs, drawer } = renderSiteNavigation({
      surface: "docs",
      forum: "http://127.0.0.1:18796",
      forumMenus: false,
    });
    for (const html of [tabs, drawer]) {
      expect(hrefs(html)).toEqual([
        "http://127.0.0.1:18796/",
        "https://livemap.ts-mc.net",
        "/",
        "https://stats.ts-mc.net",
      ]);
      expect(html).not.toContain("<button");
    }
  });

  test("shows every tab as another site's to the account surface", () => {
    const account = {
      surface: "account",
      forum: "https://ts-mc.net",
      forumMenus: true,
    } as const;
    const { tabs, drawer } = renderSiteNavigation(account);
    for (const html of [tabs, drawer]) {
      expect(html).not.toContain("aria-current");
      expect(hrefs(html)).toContain("https://stats.ts-mc.net");
    }
    expect(() =>
      renderSiteNavigation({
        ...account,
        sections: [{ id: "chat", title: "Chat", href: "/settings" }],
      }),
    ).toThrow("no tab");
  });

  test("needs a bare forum origin", () => {
    expect(() =>
      renderSiteNavigation({
        surface: "docs",
        forum: "https://ts-mc.net/forums/",
        forumMenus: true,
      }),
    ).toThrow("forum origin");
  });

  // Recorded from renderSiteNavigation before surfaces could pass sections.
  test("renders exactly the recorded markup when no sections are given", () => {
    const cases = [
      ["docs", true, docsMenus],
      ["docs", false, docsPlain],
      ["stats", true, statsMenus],
      ["stats", false, statsPlain],
    ] as const;
    for (const [surface, forumMenus, recorded] of cases) {
      expect(
        renderSiteNavigation({
          surface,
          forum: "https://ts-mc.net",
          forumMenus,
        }),
      ).toEqual(recorded);
    }
  });

  test("lists a surface's sections under its drawer row, expanded", () => {
    const sections = [
      { id: "overview", title: "Overview", href: "/" },
      { id: "players", title: "Players & more", href: "/players" },
    ];
    const plain = renderSiteNavigation({
      surface: "stats",
      forum: "https://ts-mc.net",
      forumMenus: true,
    });
    const { tabs, drawer } = renderSiteNavigation({
      surface: "stats",
      forum: "https://ts-mc.net",
      forumMenus: true,
      sections,
    });
    const row =
      '<div class="stormSiteDrawerEl"><div class="stormSiteDrawerRow"><a href="/" aria-current="page">Stats</a><button type="button" class="stormSiteDrawerToggle" aria-expanded="true" aria-controls="storm-drawer-stormStats" aria-label="Stats menu">';
    expect(drawer).toContain(row);
    expect(drawer).toContain(
      '<div class="stormSiteDrawerSub" id="storm-drawer-stormStats"><a href="/" data-storm-section="overview">Overview</a><a href="/players" data-storm-section="players">Players &amp; more</a></div></div>',
    );
    // Only the surface's own drawer row changes; the desktop row never does.
    expect(tabs).toBe(plain.tabs);
    const own = '<a href="/" aria-current="page">Stats</a>';
    const [before, after] = plain.drawer.split(own);
    expect(drawer.startsWith(before ?? "")).toBe(true);
    expect(drawer.endsWith(after ?? "")).toBe(true);
  });

  test("rejects sections that are not the surface's own unique paths", () => {
    expect(() => renderStatsSections([])).toThrow("must not be empty");
    expect(() =>
      renderStatsSections([
        { id: "x", title: "X", href: "https://ts-mc.net/" },
      ]),
    ).toThrow("Invalid");
    expect(() =>
      renderStatsSections([{ id: "x", title: "X", href: "//evil" }]),
    ).toThrow("Invalid");
    expect(() =>
      renderStatsSections([
        { id: "x", title: "X", href: "/a" },
        { id: "x", title: "Y", href: "/b" },
      ]),
    ).toThrow("unique");
  });

  test("puts a surface's own tabs after its tab", () => {
    const events = { id: "events", title: "Events", href: "/events" };
    const { tabs, drawer } = renderSiteNavigation({
      surface: "stats",
      forum: "https://ts-mc.net",
      forumMenus: true,
      sections: [{ id: "overview", title: "Overview", href: "/" }],
      tabs: [events],
    });
    const link = '<a href="/events" data-storm-section="events">Events</a>';
    expect(tabs).toContain(`<a href="/" aria-current="page">Stats</a>${link}`);
    // After the Stats row, outside its list of sections.
    expect(drawer).toContain(`</div></div>${link}`);
    expect(() =>
      renderSiteNavigation({
        surface: "stats",
        forum: "https://ts-mc.net",
        forumMenus: true,
        tabs: [events, events],
      }),
    ).toThrow("unique");
  });
});

describe("LiveMap in the shared navigation", () => {
  test("gives LiveMap its own tab", () => {
    const { tabs, drawer } = renderSiteNavigation({
      surface: "livemap",
      forum: "https://ts-mc.net",
      forumMenus: true,
    });
    for (const html of [tabs, drawer]) {
      expect(html).toContain('<a href="/" aria-current="page">LiveMap</a>');
      expect(html.match(/aria-current/g)).toHaveLength(1);
    }
  });
});
