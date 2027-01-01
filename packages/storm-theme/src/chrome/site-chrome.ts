import { resolveTheme, themeCatalog } from "#src/catalog.ts";
import { renderSiteNavigation, type SiteSection } from "#src/navigation.ts";
import { startSiteHeader } from "#src/site-header.ts";
import footer from "./footer.html?raw";
import head from "./head.html?raw";
import header from "./header.html?raw";

const FORUM = "https://ts-mc.net";

type StormTheme = (typeof themeCatalog.themes)[number];

export type SiteChrome = {
  readonly surface: "stats" | "account";
  /** Whether appearance preferences follow the forum or stay on this site. */
  readonly sync: "forum" | "local";
  /** HTML in the header's account area until a script fills it. */
  readonly account: string;
  /** The header's search link. */
  readonly search: { readonly href: string; readonly label: string };
  /** The footer's line about this site. */
  readonly credit: string;
  readonly sections?: readonly SiteSection[];
  readonly tabs?: readonly SiteSection[];
};

function themeOn(now: Date): StormTheme {
  const id = resolveTheme("auto", true, now);
  const theme = themeCatalog.themes.find((entry) => entry.id === id);
  if (theme === undefined) throw new Error("Missing Storm theme");
  return theme;
}

function cssProperty(name: string): string {
  return `--storm-${name.replaceAll(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
}

/** A theme's colours and scenery, for the mode that `color-scheme` picks. */
function paletteOf(theme: StormTheme): string {
  const dark = new Map(Object.entries(theme.palettes.dark));
  const scenery = themeCatalog.scenery[theme.scenery];
  if (scenery === undefined) throw new Error("Missing Storm scenery");
  const declarations = Object.entries(theme.palettes.light).map(
    ([name, light]) => {
      const darkValue = dark.get(name);
      if (darkValue === undefined) throw new Error(`Missing dark ${name}`);
      return `${cssProperty(name)}: light-dark(${light}, ${darkValue});`;
    },
  );
  declarations.push(
    `--storm-scenery: url("/storm/${scenery.desktop}");`,
    `--storm-scenery-mobile: url("/storm/${scenery.mobile}");`,
    `--storm-decoration: ${theme.decoration === null ? "none" : `url("/storm/${theme.decoration}")`};`,
  );
  return declarations.join(" ");
}

/** First-paint palette until the browser adapter applies saved preferences. */
export function initialPaletteCss(now: Date): string {
  return `:root { color-scheme: light dark; ${paletteOf(themeOn(now))} }`;
}

/**
 * Every theme's palette, for a page that runs no script. Its server names the
 * theme in `data-storm-theme` and the mode in `data-storm-appearance`.
 */
export function allPalettesCss(): string {
  return [
    ":root { color-scheme: light dark; }",
    ...["light", "dark"].map(
      (mode) =>
        `:root[data-storm-appearance="${mode}"] { color-scheme: ${mode}; }`,
    ),
    ...themeCatalog.themes.map(
      (theme) =>
        `:root[data-storm-theme="${theme.id}"] { ${paletteOf(theme)} }`,
    ),
  ].join("\n");
}

export function replaceMarker(
  html: string,
  marker: string,
  value: string,
): string {
  if (!html.includes(marker))
    throw new Error(`The page HTML is missing ${marker}`);
  return html.replaceAll(marker, () => value);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll('"', "&quot;");
}

/**
 * Fills a page's static Storm chrome, as a site's Vite `transformIndexHtml`
 * step: the head, header and footer, the season's logo and the shared
 * navigation. The browser adapter reads this chrome at load, before any client
 * framework mounts. The site serves this package's `assets` at `/storm/`.
 */
export function renderSiteChrome(
  html: string,
  now: Date,
  site: SiteChrome,
): string {
  const theme = themeOn(now);
  const navigation = renderSiteNavigation({
    surface: site.surface,
    forum: FORUM,
    forumMenus: true,
    ...(site.sections === undefined ? {} : { sections: site.sections }),
    ...(site.tabs === undefined ? {} : { tabs: site.tabs }),
  });
  const options = themeCatalog.themes
    .map(
      (entry) =>
        `<option value="${entry.id}">${escapeHtml(entry.name)}</option>`,
    )
    .join("");
  // In this order: a part must be in place before the markers inside it.
  const parts: readonly (readonly [marker: string, value: string])[] = [
    ["<!-- storm:head -->", head.trim()],
    ["<!-- storm:header -->", header.trim()],
    ["<!-- storm:footer -->", footer.trim()],
    ["__STORM_THEME__", theme.id],
    ["__STORM_SURFACE__", site.surface],
    ["__STORM_SYNC__", site.sync],
    ["__STORM_LOGO__", theme.logos.light],
    ["__STORM_SEARCH_HREF__", escapeHtml(site.search.href)],
    ["__STORM_SEARCH_LABEL__", escapeHtml(site.search.label)],
    ["__STORM_CREDIT__", escapeHtml(site.credit)],
    ["<!-- storm:account -->", site.account],
    ["<!-- storm:navigation -->", navigation.tabs],
    ["<!-- storm:drawer-navigation -->", navigation.drawer],
    ["<!-- storm:theme-options -->", options],
  ];
  return parts.reduce(
    (page, [marker, value]) => replaceMarker(page, marker, value),
    html,
  );
}

function part(parent: ParentNode, selector: string): HTMLElement {
  const element = parent.querySelector<HTMLElement>(selector);
  if (element === null)
    throw new Error(`The Storm header is missing ${selector}`);
  return element;
}

/**
 * Adds the shared header to a page that fills the window, as the first thing
 * in `#storm-theme-root`. It has no masthead and no forum search: the element
 * returned, at the end of the navigation row, is for the page's own search.
 *
 * The adapter in `./browser` fills the root's `[data-storm-account]`, so that
 * element moves into the header. The page serves this package's `assets` at
 * `/storm/`.
 */
export function mountAppHeader(root: HTMLElement, now: Date): HTMLElement {
  const theme = themeOn(now);
  const navigation = renderSiteNavigation({
    surface: "livemap",
    forum: FORUM,
    forumMenus: true,
  });

  const markers: readonly (readonly [marker: string, value: string])[] = [
    ["__STORM_LOGO__", theme.logos.light],
    ["<!-- storm:navigation -->", navigation.tabs],
    ["<!-- storm:drawer-navigation -->", navigation.drawer],
    [
      "<!-- storm:account -->",
      `<a href="${FORUM}/login/">Log in</a><a href="${FORUM}/register/">Register</a>`,
    ],
  ];
  const html = markers.reduce(
    (page, [marker, value]) => replaceMarker(page, marker, value),
    header,
  );
  const chrome = new DOMParser().parseFromString(html, "text/html");
  const bar = part(chrome, ".stormSiteHeader");
  // These describe the page's theme root, which this page already has.
  for (const name of bar.getAttributeNames())
    if (name !== "class") bar.removeAttribute(name);
  bar.dataset["stormMasthead"] = "none";
  part(bar, ".stormSiteTop").remove();
  part(bar, ".stormSiteSmallLogo").removeAttribute("tabindex");

  const account = part(root, "[data-storm-account]");
  account.hidden = false;
  account.removeAttribute("aria-hidden");
  const signedOut = part(bar, "[data-storm-account]");
  // Until the adapter knows who is visiting; it may have answered already.
  if (account.childElementCount === 0) account.append(...signedOut.childNodes);
  signedOut.replaceWith(account);

  const search = part(bar, ".stormSiteDiscovery");
  search.replaceChildren();
  root.prepend(part(chrome, ".stormSitePageHeader"));
  startSiteHeader(bar, { sidebar: null });
  return search;
}
