import { useSyncExternalStore } from "react";
import { tokens } from "@shepherdjerred/console-ui/tokens.ts";

export type ThemePreference = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export const THEME_PREFERENCES: readonly ThemePreference[] = [
  "system",
  "light",
  "dark",
];

/**
 * The one storage and cookie key every console shares, so choosing a theme in
 * one console carries across every `*.tailnet-1a49.ts.net` origin.
 */
export const THEME_STORAGE_KEY = "ops-theme";
export const THEME_COOKIE_MAX_AGE_SECONDS = 31_536_000;

const TAILNET_DOMAIN_PATTERN = /\.([^.]+\.ts\.net)$/i;

type ThemeStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * Extracts the shared Tailscale tailnet suffix (e.g. `tailnet-1a49.ts.net`)
 * from a console hostname so the theme cookie applies across all tailnet
 * origins. Returns `null` on localhost or other hosts (host-only cookie).
 */
export function tailnetCookieDomain(hostname: string): string | null {
  const match = TAILNET_DOMAIN_PATTERN.exec(hostname.trim());
  return match?.[1]?.toLowerCase() ?? null;
}

/** Reads an explicit `"light"` or `"dark"` preference from a cookie header. */
export function readThemeCookie(
  cookieString: string,
  key: string = THEME_STORAGE_KEY,
): ResolvedTheme | null {
  const prefix = `${key}=`;
  for (const part of cookieString.split(";")) {
    const trimmed = part.trim();
    if (!trimmed.startsWith(prefix)) continue;
    const raw = trimmed.slice(prefix.length).trim();
    if (raw === "light" || raw === "dark") return raw;
  }
  return null;
}

/** Formats the `document.cookie` / `Set-Cookie` assignment for a theme choice. */
export function buildThemeCookieHeader(
  preference: ThemePreference,
  options: {
    readonly key?: string;
    readonly hostname: string;
    readonly secure: boolean;
  },
): string {
  const key = options.key ?? THEME_STORAGE_KEY;
  const domain = tailnetCookieDomain(options.hostname);
  const parts = [
    preference === "system" ? `${key}=` : `${key}=${preference}`,
    ...(domain === null ? [] : [`Domain=${domain}`]),
    "Path=/",
    `Max-Age=${preference === "system" ? "0" : String(THEME_COOKIE_MAX_AGE_SECONDS)}`,
    "SameSite=Lax",
    ...(options.secure ? ["Secure"] : []),
  ];
  return parts.join("; ");
}

/**
 * Tiny synchronous anti-FOUC bootstrap script for `<head>` (must run before
 * stylesheets/modules, NOT `defer` or `type="module"`). Reads the shared
 * `ops-theme` cookie first, falls back to `localStorage["ops-theme"]`, and
 * leaves `data-theme` unset when following `prefers-color-scheme`.
 */
export const THEME_BOOTSTRAP_INLINE_SCRIPT = `(function(){try{var k="${THEME_STORAGE_KEY}",m=document.cookie.match(/(?:^|;\\s*)ops-theme=(light|dark)(?:;|$)/),t=m?m[1]:localStorage.getItem(k);if(t==="light"||t==="dark"){document.documentElement.dataset.theme=t;var c=document.querySelector('meta[name="color-scheme"]');if(c)c.content=t;}}catch(_){}})();`;

/**
 * Moves a preference an app stored under its own old key onto the shared
 * key, once: the shared key wins when both exist, and the old key is always
 * removed.
 */
export function migrateLegacyTheme(
  legacyKey: string,
  storage: ThemeStorage,
): void {
  const legacy = storage.getItem(legacyKey);
  if (legacy === null) return;
  if (storage.getItem(THEME_STORAGE_KEY) === null) {
    storage.setItem(THEME_STORAGE_KEY, legacy);
  }
  storage.removeItem(legacyKey);
}

/** `migrateLegacyTheme` on the page's localStorage; a no-op without one. */
export function migrateLegacyThemeInBrowser(legacyKey: string): void {
  try {
    migrateLegacyTheme(legacyKey, globalThis.localStorage);
  } catch {
    // No storage (headless, private mode): nothing to carry over.
  }
}

/** Anything other than an explicit light or dark choice follows the OS. */
export function parseThemePreference(value: string | null): ThemePreference {
  return value === "light" || value === "dark" ? value : "system";
}

/** The preference after `current` in the system → light → dark cycle. */
export function nextThemePreference(current: ThemePreference): ThemePreference {
  const index = THEME_PREFERENCES.indexOf(current);
  return THEME_PREFERENCES[(index + 1) % THEME_PREFERENCES.length] ?? "system";
}

/** A `<meta name="theme-color">`; `media` is empty when it has none. */
export type ThemeColorMeta = { content: string; readonly media: string };

/** The browser surfaces the store touches; tests pass fakes. */
export type ThemeEnvironment = {
  /** Called on every access because reading `localStorage` itself can throw. */
  readonly storage: () => Pick<Storage, "getItem" | "setItem" | "removeItem">;
  readonly darkQuery: {
    readonly matches: boolean;
    addEventListener: (type: "change", listener: () => void) => void;
  };
  readonly root: { readonly dataset: DOMStringMap };
  /** Reports another tab writing a storage key. */
  readonly onStorage: (
    listener: (key: string | null, value: string | null) => void,
  ) => void;
  /** The page's `theme-color` metas, kept equal to the `bg` token on screen. */
  readonly themeColorMetas?: () => Iterable<ThemeColorMeta>;
  /** Optional `<meta name="color-scheme">` kept aligned with the override. */
  readonly colorSchemeMeta?: () => { content: string } | null;
  /** Reads `document.cookie` for cross-origin tailnet theme sync. */
  readonly readCookie?: () => string;
  /** Writes a cookie assignment string to `document.cookie`. */
  readonly writeCookie?: (cookie: string) => void;
  /** Hostname and protocol used to scope the shared tailnet domain cookie. */
  readonly location?: { readonly hostname: string; readonly protocol: string };
  /** Re-syncs cross-origin tabs when the document becomes visible or focused. */
  readonly onFocusSync?: (listener: () => void) => void;
  /** Optional non-blocking `POST /api/theme` keep-alive refresh on toggle. */
  readonly notifyThemeEndpoint?: (preference: ThemePreference) => void;
};

export type ThemeStore = {
  readonly getPreference: () => ThemePreference;
  readonly getResolvedTheme: () => ResolvedTheme;
  readonly setThemePreference: (next: ThemePreference) => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly useThemePreference: () => ThemePreference;
  /** The theme actually on screen, following the OS when set to system. */
  readonly useResolvedTheme: () => ResolvedTheme;
};

function noop(): void {
  // Nothing to listen to without a browser.
}

/**
 * No DOM (server rendering, unit tests without jsdom): the preference lives
 * in memory and the OS reads as light.
 */
function headlessEnvironment(): ThemeEnvironment {
  return {
    storage: () => ({
      getItem: () => null,
      setItem: noop,
      removeItem: noop,
    }),
    darkQuery: { matches: false, addEventListener: noop },
    root: { dataset: {} },
    onStorage: noop,
  };
}

async function postThemeKeepAlive(preference: ThemePreference): Promise<void> {
  try {
    await globalThis.fetch("/api/theme", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ theme: preference }),
      keepalive: true,
    });
  } catch {
    // Optional keep-alive endpoint; swallows offline or unsupported-route errors.
  }
}

function sendThemeKeepAlive(preference: ThemePreference): void {
  if (typeof globalThis.fetch !== "function" || !("location" in globalThis)) {
    return;
  }
  const { protocol } = globalThis.location;
  if (protocol !== "https:" && protocol !== "http:") return;
  void postThemeKeepAlive(preference);
}

function browserEnvironment(): ThemeEnvironment {
  if (
    !("document" in globalThis) ||
    typeof globalThis.matchMedia !== "function"
  ) {
    return headlessEnvironment();
  }
  return {
    storage: () => globalThis.localStorage,
    darkQuery: globalThis.matchMedia("(prefers-color-scheme: dark)"),
    root: document.documentElement,
    onStorage: (listener) => {
      globalThis.addEventListener("storage", (event) => {
        if (event instanceof StorageEvent) listener(event.key, event.newValue);
      });
    },
    themeColorMetas: () =>
      document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'),
    colorSchemeMeta: () =>
      document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]'),
    readCookie: () => {
      const value: unknown = Reflect.get(document, "cookie");
      return typeof value === "string" ? value : "";
    },
    writeCookie: (cookie) => {
      Reflect.set(document, "cookie", cookie);
    },
    location: globalThis.location,
    onFocusSync: (listener) => {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") listener();
      });
      globalThis.addEventListener("focus", listener);
    },
    notifyThemeEndpoint: sendThemeKeepAlive,
  };
}

/** The colour a `theme-color` meta should carry for this preference. */
function themeColor(
  meta: ThemeColorMeta,
  preference: ThemePreference,
  resolved: ResolvedTheme,
): string {
  const scheme = meta.media.includes("dark") ? "dark" : "light";
  const follows = preference === "system" && meta.media.includes(scheme);
  return tokens[follows ? scheme : resolved].bg;
}

/**
 * A theme preference persisted under `storageKey` (every console uses the
 * default, `ops-theme`) in both a shared tailnet domain cookie and
 * `localStorage`, and reflected as `html[data-theme]`. `system` removes the
 * attribute and expires the cookie, so the stylesheet's `prefers-color-scheme`
 * rule decides. Background tabs across origins converge on `visibilitychange`
 * and `window.focus`. Storage and cookie failures (private mode, blocked site
 * data) are tolerated, and without a DOM the store keeps the preference in
 * memory.
 */
export function createThemeStore(
  storageKey: string = THEME_STORAGE_KEY,
  environment: ThemeEnvironment = browserEnvironment(),
): ThemeStore {
  const listeners = new Set<() => void>();

  function readCookiePreference(): ResolvedTheme | null {
    if (environment.readCookie === undefined) return null;
    try {
      return readThemeCookie(environment.readCookie(), storageKey);
    } catch {
      return null;
    }
  }

  function readStoragePreference(): ThemePreference {
    try {
      return parseThemePreference(environment.storage().getItem(storageKey));
    } catch {
      return "system";
    }
  }

  function read(): ThemePreference {
    const fromCookie = readCookiePreference();
    if (fromCookie !== null) return fromCookie;
    return readStoragePreference();
  }

  let preference = read();

  const getResolvedTheme = (): ResolvedTheme => {
    if (preference !== "system") return preference;
    return environment.darkQuery.matches ? "dark" : "light";
  };

  function apply(): void {
    if (preference === "system") delete environment.root.dataset["theme"];
    else environment.root.dataset["theme"] = preference;
    const schemeMeta = environment.colorSchemeMeta?.();
    if (schemeMeta !== null && schemeMeta !== undefined) {
      schemeMeta.content = preference === "system" ? "light dark" : preference;
    }
    const resolved = getResolvedTheme();
    for (const meta of environment.themeColorMetas?.() ?? []) {
      meta.content = themeColor(meta, preference, resolved);
    }
  }

  function notify(): void {
    for (const listener of listeners) listener();
  }

  function writeStorage(next: ThemePreference): void {
    try {
      const storage = environment.storage();
      if (next === "system") storage.removeItem(storageKey);
      else storage.setItem(storageKey, next);
    } catch {
      // Storage can be unavailable; the choice still applies to this page.
    }
  }

  function persist(next: ThemePreference): void {
    writeStorage(next);
    if (environment.writeCookie !== undefined) {
      try {
        const hostname = environment.location?.hostname ?? "";
        const secure = environment.location?.protocol === "https:";
        environment.writeCookie(
          buildThemeCookieHeader(next, { key: storageKey, hostname, secure }),
        );
      } catch {
        // Cookie writes may be blocked; localStorage and in-memory state remain.
      }
    }
    environment.notifyThemeEndpoint?.(next);
  }

  function syncFromCrossOrigin(): void {
    const next: ThemePreference =
      environment.readCookie === undefined
        ? readStoragePreference()
        : (readCookiePreference() ?? "system");
    if (next === preference) return;
    preference = next;
    writeStorage(next);
    apply();
    notify();
  }

  apply();
  environment.darkQuery.addEventListener("change", () => {
    apply();
    notify();
  });
  environment.onStorage((key, value) => {
    if (key !== storageKey) return;
    preference = parseThemePreference(value);
    apply();
    notify();
  });
  environment.onFocusSync?.(syncFromCrossOrigin);

  const getPreference = (): ThemePreference => preference;
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  return {
    getPreference,
    getResolvedTheme,
    setThemePreference(next) {
      preference = next;
      persist(next);
      apply();
      notify();
    },
    subscribe,
    useThemePreference: () =>
      useSyncExternalStore(subscribe, getPreference, getPreference),
    useResolvedTheme: () =>
      useSyncExternalStore(subscribe, getResolvedTheme, getResolvedTheme),
  };
}
