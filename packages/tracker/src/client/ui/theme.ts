import { createThemeStore } from "@shepherdjerred/console-ui";

/**
 * Tracker's theme preference, on the key every console shares
 * (`ops-theme`) and reflected as `html[data-theme]`; the store also keeps
 * the `theme-color` metas equal to the shown theme's background. `index.html`
 * reads the same key before first paint so an explicit choice never flashes
 * the other scheme.
 */
export const trackerTheme = createThemeStore();
