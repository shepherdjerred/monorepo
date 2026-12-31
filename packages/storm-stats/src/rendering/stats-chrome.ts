import { resolveTheme, themeCatalog } from "@shepherdjerred/storm-theme";
import { renderSiteNavigation } from "@shepherdjerred/storm-theme/navigation";
import type { SiteSection } from "@shepherdjerred/storm-theme/navigation";
import footer from "./chrome/footer.html?raw";
import head from "./chrome/head.html?raw";
import header from "./chrome/header.html?raw";
import localPreferences from "./chrome/local-preferences.html?raw";

type StormTheme = (typeof themeCatalog.themes)[number];

function cssProperty(name: string): string {
  return `--storm-${name.replaceAll(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
}

/** First-paint palette until the browser adapter applies saved preferences. */
function initialPaletteCss(theme: StormTheme): string {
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
  return `:root { color-scheme: light dark; ${declarations.join(" ")} }`;
}

function replaceMarker(html: string, marker: string, value: string): string {
  if (!html.includes(marker))
    throw new Error(`The page HTML is missing ${marker}`);
  return html.replaceAll(marker, () => value);
}

/**
 * Fills a page's static Storm chrome (the Vite build's `transformIndexHtml`
 * step): the head, header and footer both clients share, the theme catalog's
 * palette, and the shared navigation with the client's own sections. The
 * browser adapter reads this chrome at load, before React mounts.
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
  const id = resolveTheme("auto", true, now);
  const theme = themeCatalog.themes.find((entry) => entry.id === id);
  if (theme === undefined) throw new Error("Missing Storm theme");
  const options = themeCatalog.themes
    .map(
      (entry) =>
        `<option value="${entry.id}">${entry.name.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</option>`,
    )
    .join("");
  const navigation = renderSiteNavigation({
    surface: "stats",
    forum: "https://ts-mc.net",
    forumMenus: true,
    ...own,
  });
  let output = replaceMarker(html, "<!-- storm:head -->", head.trim());
  output = replaceMarker(output, "<!-- storm:header -->", header.trim());
  output = replaceMarker(output, "<!-- storm:footer -->", footer.trim());
  output = replaceMarker(
    output,
    "<!-- storm:local-preferences -->",
    localPreferences.trim(),
  );
  output = replaceMarker(output, "__STORM_THEME__", theme.id);
  output = replaceMarker(output, "<!-- storm:navigation -->", navigation.tabs);
  output = replaceMarker(
    output,
    "<!-- storm:drawer-navigation -->",
    navigation.drawer,
  );
  output = replaceMarker(output, "__STORM_LOGO__", theme.logos.light);
  output = replaceMarker(output, "<!-- storm:theme-options -->", options);
  return replaceMarker(
    output,
    "<!-- storm:initial-palette -->",
    `<style>${initialPaletteCss(theme)}</style>`,
  );
}
