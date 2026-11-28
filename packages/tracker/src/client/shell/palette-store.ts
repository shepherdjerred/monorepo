import { createCommandPaletteStore } from "@shepherdjerred/console-ui";

/**
 * Whether Tracker's palette is open, for console-ui's `ConsoleShell`: its
 * sidebar and top-bar search buttons open the palette through this store,
 * and the phone drawer shuts while it reports open. Tracker's own shortcuts
 * bind ⌘K, so the store binds no key. The shell keeps it equal to its
 * overlay state in both directions.
 */
export const paletteStore = createCommandPaletteStore(null);
