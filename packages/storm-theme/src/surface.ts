import { z } from "zod";
import { syncAppearanceOptions } from "./appearance.ts";
import { themeCatalog } from "./catalog.ts";
import type { StormPreferences } from "./preferences.ts";

type Theme = (typeof themeCatalog.themes)[number];
/** The forum styles itself natively; the other surfaces are standalone sites. */
export const SurfaceSchema = z.enum([
  "forum",
  "docs",
  "stats",
  "livemap",
  "account",
]);
export type Surface = z.infer<typeof SurfaceSchema>;

export function applySurface(
  theme: Theme,
  mode: "light" | "dark",
  surface: Surface,
  base: URL,
): void {
  const html = document.documentElement;
  html.dataset["stormTheme"] = theme.id;
  html.dataset["stormMode"] = mode;
  html.dataset["stormSurface"] = surface;
  const palette = theme.palettes[mode];
  for (const [name, value] of Object.entries(palette))
    html.style.setProperty(
      "--storm-" +
        name.replaceAll(/[A-Z]/g, (letter) => "-" + letter.toLowerCase()),
      value,
    );
  if (surface !== "forum") applySite(theme, mode, base);
  for (const img of document.querySelectorAll<HTMLImageElement>(
    ".stormWelcome img",
  ))
    img.src = new URL(theme.contentLogos[mode], base).href;
}

function applySite(theme: Theme, mode: "light" | "dark", base: URL) {
  const html = document.documentElement;
  html.dataset["theme"] = mode;
  html.style.colorScheme = mode;
  const scenery = themeCatalog.scenery[theme.scenery];
  if (scenery === undefined) throw new Error("Missing Storm scenery");
  html.style.setProperty(
    "--storm-scenery",
    `url("${new URL(scenery.desktop, base).href}")`,
  );
  html.style.setProperty(
    "--storm-scenery-mobile",
    `url("${new URL(scenery.mobile, base).href}")`,
  );
  html.style.setProperty(
    "--storm-decoration",
    theme.decoration === null
      ? "none"
      : `url("${new URL(theme.decoration, base).href}")`,
  );
  for (const meta of document.head.querySelectorAll('meta[name="theme-color"]'))
    meta.remove();
  const meta = document.createElement("meta");
  meta.name = "theme-color";
  meta.content = theme.palettes[mode].metaThemeColor;
  document.head.append(meta);
  for (const img of document.querySelectorAll<HTMLImageElement>(
    "[data-storm-logo]",
  ))
    img.src = new URL(theme.logos[mode], base).href;
}

const appearanceNames = {
  system: "System",
  light: "Light",
  dark: "Dark",
} as const;

/** The forum's style chooser label: "The Storm · System · Follow calendar". */
export function preferencesLabel(preferences: StormPreferences): string {
  const theme =
    preferences.theme === "auto"
      ? "Follow calendar"
      : themeCatalog.themes.find((entry) => entry.id === preferences.theme)
          ?.name;
  if (theme === undefined) throw new Error("Unknown Storm theme");
  return `The Storm · ${appearanceNames[preferences.appearance]} · ${theme}`;
}

export function syncControls(
  root: ParentNode,
  preferences: StormPreferences,
): void {
  for (const label of root.querySelectorAll<HTMLElement>(
    "[data-storm-preferences-label]",
  ))
    label.textContent = preferencesLabel(preferences);
  syncAppearanceOptions(root, preferences.appearance);
  for (const form of root.querySelectorAll<HTMLFormElement>(
    "[data-storm-preferences]",
  )) {
    for (const field of form.querySelectorAll<HTMLSelectElement>("select"))
      field.value =
        field.name === "storm_mode"
          ? preferences.appearance
          : preferences.theme;
    const effects = form.querySelector<HTMLInputElement>(
      'input[name="storm_effects"]',
    );
    if (effects !== null) effects.checked = preferences.effects;
  }
}
