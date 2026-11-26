import {
  createThemeStore,
  THEME_STORAGE_KEY,
} from "@shepherdjerred/console-ui";

/** Where Delivery kept the preference before it joined the shared key. */
export const LEGACY_THEME_KEY = "delivery-theme";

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

/** Delivery's theme preference on the shared `ops-theme` key. */
export const deliveryTheme = createThemeStore();
