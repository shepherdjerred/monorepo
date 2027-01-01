import { describe, expect, test } from "vitest";
import { themeCatalog } from "#src/catalog.ts";
import {
  allPalettesCss,
  initialPaletteCss,
  renderSiteChrome,
} from "#src/chrome/site-chrome.ts";

const CHRISTMAS = new Date("2026-12-20T20:00:00Z");
const PAGE = `<html data-storm-theme="__STORM_THEME__">
<!-- storm:head --><!-- storm:header --><!-- storm:footer --></html>`;

const site = {
  surface: "account",
  sync: "local",
  account: '<a href="/settings">Sign in</a>',
  search: { href: "https://ts-mc.net/search/", label: "Search" },
  credit: "Player settings & more",
} as const;

describe("shared site chrome", () => {
  test("fills every marker for a site without a tab", () => {
    const html = renderSiteChrome(PAGE, CHRISTMAS, site);
    expect(html).toContain('data-storm-theme="christmas"');
    expect(html).toContain('data-storm-surface="account"');
    expect(html).toContain('data-storm-sync="local"');
    expect(html).toContain(
      '<div data-storm-account><a href="/settings">Sign in</a></div>',
    );
    expect(html).toContain("Player settings &amp; more");
    expect(html).not.toMatch(/__STORM_|<!-- storm:/u);
    // No tab is this site's own, and nothing relies on a title tooltip.
    expect(html).not.toContain('aria-current="page"');
    expect(html).not.toContain(" title=");
  });

  test("refuses a page without a place for a part", () => {
    expect(() => renderSiteChrome("<html></html>", CHRISTMAS, site)).toThrow(
      "missing <!-- storm:head -->",
    );
  });

  test("paints every theme for a page without a script", () => {
    const css = allPalettesCss();
    expect(css).toContain(
      ':root[data-storm-appearance="dark"] { color-scheme: dark; }',
    );
    for (const { id } of themeCatalog.themes)
      expect(css).toMatch(
        new RegExp(
          `\\[data-storm-theme="${id}"\\] \\{ --storm-chrome-bg: light-dark\\(`,
          "u",
        ),
      );
  });

  test("paints both modes of the season's palette", () => {
    const css = initialPaletteCss(CHRISTMAS);
    expect(css).toMatch(
      /--storm-chrome-bg: light-dark\(#[\da-f]{6}, #[\da-f]{6}\);/u,
    );
    expect(css).toContain('--storm-decoration: url("/storm/');
  });
});
