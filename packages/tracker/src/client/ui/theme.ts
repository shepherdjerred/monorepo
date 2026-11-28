import {
  createThemeStore,
  migrateLegacyThemeInBrowser,
} from "@shepherdjerred/console-ui";

/** Where Tracker kept the preference before it joined the shared key. */
const LEGACY_THEME_KEY = "tracker.theme";

migrateLegacyThemeInBrowser(LEGACY_THEME_KEY);

/**
 * Tracker's theme preference, on the key every console shares
 * (`ops-theme`) and reflected as `html[data-theme]`; the store also keeps
 * the `theme-color` metas equal to the shown theme's background. `index.html`
 * reads the same key (and the old one, during the move) before first paint
 * so an explicit choice never flashes the other scheme.
 */
export const trackerTheme = createThemeStore();
