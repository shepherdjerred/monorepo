import type { ThemePreference } from "@shepherdjerred/orange/shared/types.ts";

const STORAGE_KEY = "orange-color-scheme";

export function readStoredTheme(): ThemePreference {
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

export function subscribeThemeStorage(
  onChange: (next: ThemePreference) => void,
): () => void {
  const listener = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    const next = readStoredTheme();
    applyThemePreference(next, false);
    onChange(next);
  };
  globalThis.addEventListener("storage", listener);
  return () => {
    globalThis.removeEventListener("storage", listener);
  };
}
