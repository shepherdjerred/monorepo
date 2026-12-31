import {
  initialPaletteCss,
  renderSiteChrome,
} from "@shepherdjerred/storm-theme/chrome";

const PALETTE = "/* storm:initial-palette */";

/** Fills next.html's static Storm chrome. The build and the tests share it. */
export function renderAccountChrome(html: string, now: Date): string {
  return renderSiteChrome(html, now, {
    surface: "account",
    // The forum accepts saved preferences from its other sites, not this one.
    sync: "local",
    account: "",
    search: { href: "/settings#settings-search", label: "Search settings" },
    credit: "The Storm player settings",
  });
}

/** The palette goes in a stylesheet, because this site refuses inline styles. */
export function fillPalette(css: string, now: Date): string {
  if (!css.includes(PALETTE)) throw new Error("The palette marker is missing");
  return css.replace(PALETTE, () => initialPaletteCss(now));
}
