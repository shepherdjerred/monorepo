import { DEFAULT_ACCOUNT_PREFERENCES } from "@shepherdjerred/orange/shared/choices.ts";
import type { AccountPreferences } from "@shepherdjerred/orange/shared/types.ts";

/** How Orange looks on this device. An account's own choices replace these. */
export type Appearance = Pick<
  AccountPreferences,
  "palette" | "colorMode" | "showKnownUsers"
>;

// Also read by the inline script in index.html, before the first paint.
const STORAGE_KEY = "orange-appearance";
// Theme choices from before palettes existed. Everyone starts again on System.
const RETIRED_STORAGE_KEY = "orange-color-scheme";

export function pickAppearance(source: Appearance): Appearance {
  const { palette, colorMode, showKnownUsers } = source;
  return { palette, colorMode, showKnownUsers };
}

function parseAppearance(raw: string | null): Appearance {
  const defaults = pickAppearance(DEFAULT_ACCOUNT_PREFERENCES);
  if (raw === null) return defaults;
  const value: unknown = JSON.parse(raw);
  if (typeof value !== "object" || value === null) return defaults;
  const palette: unknown = Reflect.get(value, "palette");
  const colorMode: unknown = Reflect.get(value, "colorMode");
  return {
    palette: palette === "catppuccin" ? palette : defaults.palette,
    colorMode:
      colorMode === "light" || colorMode === "dark"
        ? colorMode
        : defaults.colorMode,
    showKnownUsers: Reflect.get(value, "showKnownUsers") !== false,
  };
}

function readStored(): Appearance {
  try {
    globalThis.localStorage.removeItem(RETIRED_STORAGE_KEY);
    return parseAppearance(globalThis.localStorage.getItem(STORAGE_KEY));
  } catch {
    // Storage is blocked or holds something unreadable.
    return pickAppearance(DEFAULT_ACCOUNT_PREFERENCES);
  }
}

const DEFAULT_APPEARANCE: Appearance = pickAppearance(
  DEFAULT_ACCOUNT_PREFERENCES,
);

// Kept outside storage so a choice still applies when storage is blocked.
let current = readStored();
const listeners = new Set<() => void>();

export function getAppearance(): Appearance {
  return current;
}

export function getDefaultAppearance(): Appearance {
  return DEFAULT_APPEARANCE;
}

export function subscribeAppearance(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

/** Matches the browser's own bar to the header's color. */
function paintBrowserBar(): void {
  const probe = document.createElement("div");
  probe.style.color = "var(--hn-bg-header)";
  document.body.append(probe);
  const { color } = getComputedStyle(probe);
  probe.remove();
  for (const meta of document.querySelectorAll<HTMLMetaElement>(
    'meta[name="theme-color"]',
  )) {
    meta.content = color;
  }
}

function paint(): void {
  document.documentElement.dataset["palette"] = current.palette;
  const scheme = document.querySelector<HTMLMetaElement>(
    'meta[name="color-scheme"]',
  );
  if (scheme !== null) {
    scheme.content =
      current.colorMode === "system" ? "light dark" : current.colorMode;
  }
  paintBrowserBar();
}

export function applyAppearance(next: Appearance, persist = true): void {
  current = pickAppearance(next);
  paint();
  for (const listener of listeners) listener();
  if (!persist) return;
  try {
    globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
  } catch {
    // The choice still applies until the page closes.
  }
}

function onStorage(event: StorageEvent): void {
  if (event.key !== STORAGE_KEY && event.key !== null) return;
  applyAppearance(readStored(), false);
}

/** Follows the system's light or dark setting and choices from other tabs. */
export function startAppearanceSync(): () => void {
  const systemDark = globalThis.matchMedia("(prefers-color-scheme: dark)");
  paint();
  globalThis.addEventListener("storage", onStorage);
  systemDark.addEventListener("change", paintBrowserBar);
  return () => {
    globalThis.removeEventListener("storage", onStorage);
    systemDark.removeEventListener("change", paintBrowserBar);
  };
}
