import { describe, expect, test } from "vitest";
import {
  NavigationSchema,
  renderSiteNavigation,
  stormNavigation,
} from "#src/navigation.ts";
import navigation from "#data/navigation.json";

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
    expect(tabs).toContain(">What's new</a>");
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

  test("needs a bare forum origin", () => {
    expect(() =>
      renderSiteNavigation({
        surface: "docs",
        forum: "https://ts-mc.net/forums/",
        forumMenus: true,
      }),
    ).toThrow("forum origin");
  });
});
