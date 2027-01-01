import { useEffect, useState } from "react";
import { runSyncViewTransition } from "#src/sync/view-transitions.ts";

export type ThemePreference = "system" | "light" | "dark";
type ResolvedScheme = "light" | "dark";

const STORAGE_KEY = "color-scheme";
const THEME_COLOR_LIGHT = "#faf9f5";
const THEME_COLOR_DARK = "#191816";
const THEME_FADE_VT = { types: ["theme-fade"] } as const;

function colorForScheme(scheme: ResolvedScheme): string {
  return scheme === "dark" ? THEME_COLOR_DARK : THEME_COLOR_LIGHT;
}

export function syncThemeColorMeta(
  effectiveScheme: ResolvedScheme,
  preference: ThemePreference = "system",
): void {
  if (typeof document === "undefined") return;
  const metas = document.querySelectorAll<HTMLMetaElement>(
    'meta[name="theme-color"]',
  );
  for (const meta of metas) {
    if (preference === "system" && meta.media.includes("dark")) {
      meta.content = THEME_COLOR_DARK;
    } else if (preference === "system" && meta.media.includes("light")) {
      meta.content = THEME_COLOR_LIGHT;
    } else {
      meta.content = colorForScheme(effectiveScheme);
    }
  }
}

function readStoredPreference(): ThemePreference {
  try {
    const val = localStorage.getItem(STORAGE_KEY);
    if (val === "light" || val === "dark") return val;
    return "system";
  } catch {
    return "system";
  }
}

function readSystemScheme(): ResolvedScheme {
  return typeof globalThis.matchMedia === "function" &&
    globalThis.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function readEffectiveScheme(systemScheme: ResolvedScheme): ResolvedScheme {
  if (typeof document === "undefined") return systemScheme;
  const content = document
    .querySelector<HTMLMetaElement>('meta[name="color-scheme"]')
    ?.content.trim();
  if (content === "light" || content === "dark") return content;
  return systemScheme;
}

function resolveEffectiveScheme(
  pref: ThemePreference,
  systemScheme: ResolvedScheme,
): ResolvedScheme {
  return pref === "system" ? systemScheme : pref;
}

function applyMetaColorScheme(pref: ThemePreference): void {
  if (typeof document === "undefined") return;
  const meta = document.querySelector<HTMLMetaElement>(
    'meta[name="color-scheme"]',
  );
  if (meta !== null) {
    meta.content = pref === "system" ? "light dark" : pref;
  }
}

function persistPreference(pref: ThemePreference): void {
  try {
    if (pref === "system") {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, pref);
    }
  } catch {
    // Still applied to the page even when storage is unavailable.
  }
}

function commitThemePreference(
  pref: ThemePreference,
  onApply?: () => void,
): void {
  const systemScheme = readSystemScheme();
  const nextEffective = resolveEffectiveScheme(pref, systemScheme);
  const changed = readEffectiveScheme(systemScheme) !== nextEffective;
  const apply = () => {
    applyMetaColorScheme(pref);
    syncThemeColorMeta(nextEffective, pref);
    onApply?.();
  };
  persistPreference(pref);
  if (!changed) {
    apply();
    return;
  }
  runSyncViewTransition(apply, THEME_FADE_VT);
}

export function useThemePreference(): {
  readonly preference: ThemePreference;
  readonly systemScheme: ResolvedScheme;
  readonly setPreference: (next: ThemePreference) => void;
} {
  const [preference, setPreferenceState] = useState<ThemePreference>(() =>
    readStoredPreference(),
  );
  const [systemScheme, setSystemScheme] =
    useState<ResolvedScheme>(readSystemScheme);

  useEffect(() => {
    const initialPref = readStoredPreference();
    const initialSystem = readSystemScheme();
    syncThemeColorMeta(
      resolveEffectiveScheme(initialPref, initialSystem),
      initialPref,
    );

    const media = globalThis.matchMedia("(prefers-color-scheme: dark)");
    const onMediaChange = (event: MediaQueryListEvent) => {
      const nextSystem: ResolvedScheme = event.matches ? "dark" : "light";
      setSystemScheme(nextSystem);
      // Never delete a stored override when the OS changes to match it.
      if (readStoredPreference() === "system") {
        syncThemeColorMeta(nextSystem, "system");
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY || event.key === null) {
        const next = readStoredPreference();
        setPreferenceState(next);
        applyMetaColorScheme(next);
        syncThemeColorMeta(
          resolveEffectiveScheme(next, readSystemScheme()),
          next,
        );
      }
    };
    media.addEventListener("change", onMediaChange);
    globalThis.addEventListener("storage", onStorage);
    return () => {
      media.removeEventListener("change", onMediaChange);
      globalThis.removeEventListener("storage", onStorage);
    };
  }, []);

  const setPreference = (next: ThemePreference) => {
    commitThemePreference(next, () => {
      setPreferenceState(next);
    });
  };

  return { preference, systemScheme, setPreference };
}
