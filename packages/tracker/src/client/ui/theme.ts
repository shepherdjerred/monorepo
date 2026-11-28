import {
  createThemeStore,
  THEME_STORAGE_KEY,
} from "@shepherdjerred/console-ui";

/** Where Tracker kept the preference before it joined the shared key. */
export const LEGACY_THEME_KEY = "tracker.theme";

/**
 * Moves a preference stored under the old key onto the shared one, once: the
 * shared key wins when both exist, and the old key is always removed.
 */
export function migrateLegacyTheme(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
): void {
  const legacy = storage.getItem(LEGACY_THEME_KEY);
  if (legacy === null) return;
  if (storage.getItem(THEME_STORAGE_KEY) === null) {
    storage.setItem(THEME_STORAGE_KEY, legacy);
  }
  storage.removeItem(LEGACY_THEME_KEY);
}

function migrateInBrowser(): void {
  try {
    migrateLegacyTheme(globalThis.localStorage);
  } catch {
    // No storage (headless, private mode): nothing to carry over.
  }
}

migrateInBrowser();

/**
 * Tracker's theme preference, on the key every console shares
 * (`ops-theme`) and reflected as `html[data-theme]`; the store also keeps
 * the `theme-color` metas equal to the shown theme's background. `index.html`
 * reads the same key (and the old one, during the move) before first paint
 * so an explicit choice never flashes the other scheme.
 */
export const trackerTheme = createThemeStore();
