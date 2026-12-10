import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { resolveTheme, themeCatalog } from "@shepherdjerred/storm-theme";
import { renderSiteNavigation } from "@shepherdjerred/storm-theme/navigation";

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

const OWN_DRAWER_LINK = /<a href="\/" aria-current="page">[^<]*<\/a>/gu;
const DRAWER_CHEVRON =
  /<button type="button" class="stormSiteDrawerToggle"[^>]*>(<svg[\s\S]*?<\/svg>)<\/button>/u;

/**
 * Gives the drawer's Stats row the theme's own row, toggle and sub-list
 * pattern, as the forum's off-canvas menu lists a tab's section links under
 * it. React fills the sub-list with the stats sections for this listener.
 */
function withStatsDrawerSections(drawer: string): string {
  const own = drawer.match(OWN_DRAWER_LINK);
  const chevron = DRAWER_CHEVRON.exec(drawer)?.[1];
  if (own?.length !== 1 || chevron === undefined) {
    throw new Error("Storm drawer navigation changed shape");
  }
  return drawer.replace(
    own[0],
    `<div class="stormSiteDrawerEl"><div class="stormSiteDrawerRow">${own[0]}<button type="button" class="stormSiteDrawerToggle" aria-expanded="false" aria-controls="storm-drawer-stats" aria-label="Stats menu">${chevron}</button></div><div class="stormSiteDrawerSub" id="storm-drawer-stats" data-stats-drawer-sections hidden></div></div>`,
  );
}

function replaceMarker(html: string, marker: string, value: string): string {
  if (!html.includes(marker))
    throw new Error(`index.html is missing ${marker}`);
  return html.replaceAll(marker, value);
}

/** Fills the static Storm chrome in index.html from the shared theme catalog and navigation. */
function stormChrome(): Plugin {
  return {
    name: "storm-stats-chrome",
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        const id = resolveTheme("auto", true, new Date());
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
          withStatsDrawerSections(navigation.drawer),
        );
        output = replaceMarker(output, "__STORM_LOGO__", theme.logos.light);
        output = replaceMarker(output, "<!-- storm:theme-options -->", options);
        return replaceMarker(
          output,
          "<!-- storm:initial-palette -->",
          `<style>${initialPaletteCss(theme)}</style>`,
        );
      },
    },
  };
}

export default defineConfig({
  plugins: [stormChrome(), react()],
  build: { outDir: "dist/client", emptyOutDir: true, sourcemap: true },
  server: {
    host: "127.0.0.1",
    port: 7423,
    strictPort: true,
    proxy: {
      "/healthz": "http://127.0.0.1:7420",
      "/readyz": "http://127.0.0.1:7420",
      "/api": "http://127.0.0.1:7421",
    },
  },
});
