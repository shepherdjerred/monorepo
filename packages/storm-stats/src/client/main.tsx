import { StrictMode } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import {
  initStaticBrowserErrors,
  reportCaughtBrowserError,
} from "@shepherdjerred/bugsink-config/browser";
import "@shepherdjerred/storm-theme/styles.css";
import "@shepherdjerred/storm-theme/site.css";
import "@shepherdjerred/storm-theme/browser";
import { startSiteHeader } from "@shepherdjerred/storm-theme/site-header";
import { App } from "./app.tsx";
import "./styles/tokens.css";
import "./styles/layout.css";
import "./styles/components.css";
import "./styles/domains.css";

initStaticBrowserErrors({
  dsn: "https://5ef536cf7dda4a7fbc325038973f8374@logging.sjer.red/23",
  service: "storm-stats",
  hostname: location.hostname,
  allowedHosts: ["stats.ts-mc.net", "storm-stats.tailnet-1a49.ts.net"],
  production: import.meta.env.PROD,
  release: import.meta.env["VITE_RELEASE"],
});
function requireElement(selector: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(selector);
  if (element === null) {
    throw new Error(`storm-stats page is missing ${selector}`);
  }
  return element;
}

startSiteHeader(requireElement("#storm-theme-root"), { sidebar: null });
const subNav = requireElement(".stormSiteSubNav");
const breadcrumbSlot = requireElement("[data-stats-breadcrumbs]");
const pageHeaderSlot = requireElement("[data-stats-page-header]");
const drawer = requireElement(".stormSiteDrawer");
const drawerClose = requireElement("[data-storm-menu-close]");
const content = requireElement("#storm-content");
// The theme lists the public stats sections under the drawer's Stats row.
const drawerSections = requireElement(
  ".stormSiteDrawer .stormSiteDrawerSub:has(> a[data-storm-section])",
);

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

createRoot(requireElement("#root"), {
  onCaughtError: reportCaughtBrowserError,
}).render(
  <StrictMode>
    <App
      placeSectionNav={(nav) => createPortal(nav, subNav)}
      placeBreadcrumbs={(trail) => createPortal(trail, breadcrumbSlot)}
      drawerSections={drawerSections}
      pageHeaderSlot={pageHeaderSlot}
      closeDrawer={() => {
        // The theme returns focus to the menu button when the dialog's close
        // event fires; the new page's content then takes it, as after any
        // other in-app navigation.
        drawer.addEventListener(
          "close",
          () => {
            content.focus({ preventScroll: true });
          },
          { once: true },
        );
        drawerClose.click();
      }}
    />
  </StrictMode>,
);
