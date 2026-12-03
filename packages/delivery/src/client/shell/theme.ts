import {
  createThemeStore,
  migrateLegacyThemeInBrowser,
} from "@shepherdjerred/console-ui";

/** Where Delivery kept the preference before it joined the shared key. */
const LEGACY_THEME_KEY = "delivery-theme";

migrateLegacyThemeInBrowser(LEGACY_THEME_KEY);

/** Delivery's theme preference on the shared `ops-theme` key. */
export const deliveryTheme = createThemeStore();
