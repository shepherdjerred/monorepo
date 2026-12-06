import { resolveTheme, themeCatalog } from "@shepherdjerred/storm-theme";
import { useCallback, useEffect, useState } from "react";

export type StormAppearance = "system" | "light" | "dark";
export type StormMode = "light" | "dark";

export type StormThemeState = {
  readonly appearance: StormAppearance;
  readonly mode: StormMode;
  readonly themeChoice: string;
  readonly resolvedThemeId: string;
  readonly resolvedThemeName: string;
  readonly syncStatus: string;
};

function getSystemMode(): StormMode {
  if (
    typeof window === "undefined" ||
    typeof globalThis.matchMedia !== "function"
  ) {
    return "light";
  }
  return globalThis.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function resolveMode(appearance: StormAppearance): StormMode {
  return appearance === "system" ? getSystemMode() : appearance;
}

function findTheme(themeId: string) {
  return (
    themeCatalog.themes.find((theme) => theme.id === themeId) ??
    themeCatalog.themes[0]
  );
}

export function applyStormPaletteTokens(
  themeId: string,
  mode: StormMode,
  appearance: StormAppearance,
): void {
  const theme = findTheme(themeId);
  if (theme === undefined || typeof document === "undefined") {
    return;
  }
  const html = document.documentElement;
  html.dataset["stormTheme"] = theme.id;
  html.dataset["stormMode"] = mode;
  html.dataset["stormAppearance"] = appearance;
  html.dataset["theme"] = mode;
  html.style.colorScheme = mode;

  const palette = theme.palettes[mode];
  for (const [key, value] of Object.entries(palette)) {
    const cssVar =
      "--storm-" +
      key.replaceAll(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`);
    html.style.setProperty(cssVar, value);
  }
}

function parseAppearance(raw: string | undefined): StormAppearance {
  return raw === "light" || raw === "dark" ? raw : "system";
}

function parseMode(
  raw: string | undefined,
  appearance: StormAppearance,
): StormMode {
  return raw === "light" || raw === "dark" ? raw : resolveMode(appearance);
}

function readDomThemeState(): StormThemeState {
  if (typeof document === "undefined") {
    const theme = findTheme("normal");
    return {
      appearance: "system",
      mode: "light",
      themeChoice: "auto",
      resolvedThemeId: theme?.id ?? "normal",
      resolvedThemeName: theme?.name ?? "Classic",
      syncStatus: "",
    };
  }

  const html = document.documentElement;
  const form = document.querySelector<HTMLFormElement>(
    "[data-storm-preferences]",
  );
  const statusEl = document.querySelector<HTMLElement>("[data-storm-status]");
  const modeSelect = form?.querySelector<HTMLSelectElement>(
    'select[name="storm_mode"]',
  );
  const themeSelect = form?.querySelector<HTMLSelectElement>(
    'select[name="storm_theme"]',
  );

  const appearance = parseAppearance(
    html.dataset["stormAppearance"] ?? modeSelect?.value,
  );
  const mode = parseMode(html.dataset["stormMode"], appearance);
  const themeChoice = themeSelect?.value ?? "auto";
  const resolvedThemeId =
    html.dataset["stormTheme"] ?? resolveTheme(themeChoice, true, new Date());
  const theme = findTheme(resolvedThemeId);

  return {
    appearance,
    mode,
    themeChoice,
    resolvedThemeId: theme?.id ?? "normal",
    resolvedThemeName: theme?.name ?? "Classic",
    syncStatus: statusEl?.textContent ?? "",
  };
}

function populateHiddenThemeSelect(): void {
  if (typeof document === "undefined") {
    return;
  }
  const select = document.querySelector<HTMLSelectElement>(
    '[data-storm-preferences] select[name="storm_theme"]',
  );
  if (select === null || select.options.length > 1) {
    return;
  }
  for (const theme of themeCatalog.themes) {
    const option = document.createElement("option");
    option.value = theme.id;
    option.textContent = theme.name;
    select.append(option);
  }
}

export function useStormTheme(): {
  readonly state: StormThemeState;
  readonly setPreferences: (next: {
    readonly appearance?: StormAppearance;
    readonly themeChoice?: string;
  }) => void;
} {
  const [state, setState] = useState<StormThemeState>(() =>
    readDomThemeState(),
  );

  useEffect(() => {
    populateHiddenThemeSelect();
    const initial = readDomThemeState();
    applyStormPaletteTokens(
      initial.resolvedThemeId,
      initial.mode,
      initial.appearance,
    );
    setState(readDomThemeState());

    const observer = new MutationObserver(() => {
      setState(readDomThemeState());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: [
        "data-storm-theme",
        "data-storm-mode",
        "data-storm-appearance",
      ],
    });
    const statusEl = document.querySelector<HTMLElement>("[data-storm-status]");
    if (statusEl !== null) {
      observer.observe(statusEl, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    }
    return () => {
      observer.disconnect();
    };
  }, []);

  const setPreferences = useCallback(
    (next: {
      readonly appearance?: StormAppearance;
      readonly themeChoice?: string;
    }) => {
      populateHiddenThemeSelect();
      const current = readDomThemeState();
      const appearance = next.appearance ?? current.appearance;
      const themeChoice = next.themeChoice ?? current.themeChoice;
      const mode = resolveMode(appearance);
      const resolvedThemeId =
        themeChoice === "auto"
          ? resolveTheme("auto", true, new Date())
          : themeChoice;

      // Apply tokens immediately for snappy visual feedback.
      applyStormPaletteTokens(resolvedThemeId, mode, appearance);

      // Submit through the persistent storm-theme form so forum sync & cookie update.
      const form = document.querySelector<HTMLFormElement>(
        "[data-storm-preferences]",
      );
      if (form !== null) {
        const modeSelect = form.querySelector<HTMLSelectElement>(
          'select[name="storm_mode"]',
        );
        const themeSelect = form.querySelector<HTMLSelectElement>(
          'select[name="storm_theme"]',
        );
        if (modeSelect !== null) {
          modeSelect.value = appearance;
        }
        if (themeSelect !== null) {
          themeSelect.value = themeChoice;
        }
        if (typeof form.requestSubmit === "function") {
          form.requestSubmit();
        } else {
          form.dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true }),
          );
        }
      }

      const theme = findTheme(resolvedThemeId);
      setState({
        appearance,
        mode,
        themeChoice,
        resolvedThemeId: theme?.id ?? "normal",
        resolvedThemeName: theme?.name ?? "Classic",
        syncStatus: current.syncStatus,
      });
    },
    [],
  );

  return { state, setPreferences };
}

export function getStormThemeCatalog() {
  return themeCatalog.themes;
}
