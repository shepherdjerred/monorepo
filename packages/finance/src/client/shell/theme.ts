/** Follows the device, unless a person asks for the other one here. */

export type Theme = "light" | "dark";

const KEY = "finance-theme";

function systemTheme(): Theme {
  return globalThis.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function storedTheme(): Theme | null {
  const stored = globalThis.localStorage.getItem(KEY);
  return stored === "light" || stored === "dark" ? stored : null;
}

export function currentTheme(): Theme {
  return storedTheme() ?? systemTheme();
}

export function applyTheme(): void {
  const stored = storedTheme();
  if (stored === null) delete document.documentElement.dataset["theme"];
  else document.documentElement.dataset["theme"] = stored;
}

/** Going back to what the device uses forgets the choice, so it follows again. */
export function switchTheme(): void {
  const next = currentTheme() === "dark" ? "light" : "dark";
  if (next === systemTheme()) globalThis.localStorage.removeItem(KEY);
  else globalThis.localStorage.setItem(KEY, next);
  applyTheme();
  globalThis.dispatchEvent(new Event(THEME_EVENT));
}

const THEME_EVENT = "finance-theme";

export function onThemeChange(listener: () => void): () => void {
  const system = globalThis.matchMedia("(prefers-color-scheme: dark)");
  const onStorage = () => {
    applyTheme();
    listener();
  };
  globalThis.addEventListener(THEME_EVENT, listener);
  globalThis.addEventListener("storage", onStorage);
  system.addEventListener("change", listener);
  return () => {
    globalThis.removeEventListener(THEME_EVENT, listener);
    globalThis.removeEventListener("storage", onStorage);
    system.removeEventListener("change", listener);
  };
}
