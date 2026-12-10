import { resolveTheme, themeCatalog } from "@shepherdjerred/storm-theme";
import { renderSiteNavigation } from "@shepherdjerred/storm-theme/navigation";
import { PUBLIC_SECTIONS } from "@shepherdjerred/storm-stats/client/sections.ts";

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
    throw new Error(`index.html is missing ${marker}`);
  return html.replaceAll(marker, value);
}

/**
 * Fills the static Storm chrome in index.html from the shared theme catalog
 * and navigation (the Vite build's `transformIndexHtml` step). The browser
 * adapter reads this chrome at load, before React mounts.
 */
export function renderStatsChrome(html: string, now: Date): string {
  const id = resolveTheme("auto", true, now);
  const theme = themeCatalog.themes.find((entry) => entry.id === id);
  if (theme === undefined) throw new Error("Missing Storm theme");
  const options = themeCatalog.themes
    .map(
      (entry) =>
        `<option value="${entry.id}">${entry.name.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</option>`,
    )
    .join("");
  // The browser adapter reads this chrome at load, before React mounts.
  const navigation = renderSiteNavigation({
    surface: "stats",
    forum: "https://ts-mc.net",
    forumMenus: true,
    // One HTML file serves both listeners, so it names only the public
    // sections; the client adds the staff ones for staff viewers.
    sections: PUBLIC_SECTIONS.map((section) => ({
      id: section.id,
      title: section.label,
      href: section.href,
    })),
  });
  let output = replaceMarker(html, "__STORM_THEME__", theme.id);
  output = replaceMarker(
    output,
    "<!-- storm:navigation -->",
    navigation.tabs,
  );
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
