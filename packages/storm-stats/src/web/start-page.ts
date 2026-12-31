import { initStaticBrowserErrors } from "@shepherdjerred/errors-config/browser";
import { startSiteHeader } from "@shepherdjerred/storm-theme/site-header";

export function requireElement(selector: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(selector);
  if (element === null) {
    throw new Error(`storm-stats page is missing ${selector}`);
  }
  return element;
}

/** Error reporting, the shared header, and the footer's appearance picker. */
export function startStormPage(): void {
  initStaticBrowserErrors({
    dsn: "https://5ef536cf7dda4a7fbc325038973f8374@logging.sjer.red/23",
    service: "storm-stats",
    hostname: location.hostname,
    allowedHosts: ["stats.ts-mc.net", "storm-stats.tailnet-1a49.ts.net"],
    production: import.meta.env.PROD,
    release: import.meta.env["VITE_RELEASE"],
  });

  startSiteHeader(requireElement("#storm-theme-root"), { sidebar: null });

  // The footer appearance picker closes on Escape and outside clicks, like docs.
  for (const picker of document.querySelectorAll<HTMLDetailsElement>(
    ".stormThemeControl",
  )) {
    picker.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      picker.open = false;
      picker.querySelector("summary")?.focus();
    });
    document.addEventListener("click", (event) => {
      if (event.target instanceof Node && !picker.contains(event.target)) {
        picker.open = false;
      }
    });
  }
}

/** Closes the phone menu after an in-app link, and moves focus to the page. */
export function closeStormDrawer(): void {
  // The theme returns focus to the menu button when the dialog's close event
  // fires; the new page's content then takes it, as after any other in-app
  // navigation.
  requireElement(".stormSiteDrawer").addEventListener(
    "close",
    () => {
      requireElement("#storm-content").focus({ preventScroll: true });
    },
    { once: true },
  );
  requireElement("[data-storm-menu-close]").click();
}
