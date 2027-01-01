import {
  initialPaletteCss,
  renderSiteChrome,
  replaceMarker,
} from "@shepherdjerred/storm-theme/chrome";
import type { SiteSection } from "@shepherdjerred/storm-theme/navigation";
import localPreferences from "./chrome/local-preferences.html?raw";

/**
 * Fills a page's static Storm chrome (the Vite build's `transformIndexHtml`
 * step): the shared head, header and footer, the season's palette, and the
 * navigation with the client's own sections.
 *
 * One HTML file serves both listeners, so the navigation names only public
 * pages; the client adds the staff ones for staff viewers.
 */
export function renderStatsChrome(
  html: string,
  now: Date,
  own: {
    readonly sections: readonly SiteSection[];
    readonly tabs?: readonly SiteSection[];
  },
): string {
  const page = renderSiteChrome(html, now, {
    surface: "stats",
    sync: "forum",
    account:
      '<a href="https://ts-mc.net/login/">Log in</a> <a href="https://ts-mc.net/register/">Register</a>',
    search: { href: "/players#players-search-q", label: "Search players" },
    credit: "The Storm player statistics",
    ...own,
  });
  return replaceMarker(
    replaceMarker(
      page,
      "<!-- storm:local-preferences -->",
      localPreferences.trim(),
    ),
    "<!-- storm:initial-palette -->",
    `<style>${initialPaletteCss(now)}</style>`,
  );
}
