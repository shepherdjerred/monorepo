import type { ThemePreference } from "@shepherdjerred/orange/shared/types.ts";

const STORAGE_KEY = "orange-color-scheme";

function readStoredTheme(): ThemePreference {
  try {
    const raw = globalThis.localStorage.getItem(STORAGE_KEY);
    if (raw === "light" || raw === "dark") {
      return raw;
    }
  } catch {
    // Storage unavailable (e.g. restricted browsing mode)
  }
  return "system";
}

// The theme in use. Kept outside storage so a choice still shows when storage is
// blocked.
let currentTheme = readStoredTheme();
const themeListeners = new Set<() => void>();

export function getTheme(): ThemePreference {
  return currentTheme;
}

export function subscribeTheme(onChange: () => void): () => void {
  themeListeners.add(onChange);
  return () => {
    themeListeners.delete(onChange);
  };
}

export function resolveEffectiveScheme(
  preference: ThemePreference,
): "light" | "dark" {
  if (preference === "light" || preference === "dark") {
    return preference;
  }
  if (
    typeof globalThis.matchMedia === "function" &&
    globalThis.matchMedia("(prefers-color-scheme: dark)").matches
  ) {
    return "dark";
  }
  return "light";
}

export function applyThemePreference(
  preference: ThemePreference,
  persist = true,
): void {
  const metaContent = preference === "system" ? "light dark" : preference;
  const meta = document.querySelector<HTMLMetaElement>(
    'meta[name="color-scheme"]',
  );
  if (meta === null) {
    const created = document.createElement("meta");
    created.name = "color-scheme";
    created.content = metaContent;
    document.head.append(created);
  } else {
    meta.content = metaContent;
  }

  currentTheme = preference;
  for (const listener of themeListeners) listener();

  if (persist) {
    try {
      if (preference === "system") {
        globalThis.localStorage.removeItem(STORAGE_KEY);
      } else {
        globalThis.localStorage.setItem(STORAGE_KEY, preference);
      }
    } catch {
      // Theme still applies in-memory when storage is blocked
    }
  }
}

/** Uses the account's theme on a device that has not chosen its own. */
export function adoptAccountTheme(accountTheme: ThemePreference): void {
  if (accountTheme !== "system" && currentTheme === "system") {
    applyThemePreference(accountTheme);
  }
}

function handleThemeStorage(event: StorageEvent): void {
  if (event.key !== STORAGE_KEY && event.key !== null) return;
  applyThemePreference(readStoredTheme(), false);
}

/** Applies a theme chosen in another tab. */
export function startThemeStorageSync(): () => void {
  globalThis.addEventListener("storage", handleThemeStorage);
  return () => {
    globalThis.removeEventListener("storage", handleThemeStorage);
  };
}
