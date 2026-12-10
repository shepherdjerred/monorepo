import { StrictMode } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import "@shepherdjerred/storm-theme/styles.css";
import "@shepherdjerred/storm-theme/site.css";
import "@shepherdjerred/storm-theme/browser";
import { startSiteHeader } from "@shepherdjerred/storm-theme/site-header";
import { App } from "./app.tsx";
import "./styles/tokens.css";
import "./styles/layout.css";
import "./styles/components.css";
import "./styles/domains.css";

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
const drawerSections = requireElement("[data-stats-drawer-sections]");
const drawer = requireElement(".stormSiteDrawer");
const drawerClose = requireElement("[data-storm-menu-close]");
const content = requireElement("#storm-content");

// Like the forum's off-canvas menu, the current tab's section links start
// expanded; the click goes through the theme's own disclosure handler.
requireElement('[aria-controls="storm-drawer-stats"]').click();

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

createRoot(requireElement("#root")).render(
  <StrictMode>
    <App
      placeSectionNav={(nav) => createPortal(nav, subNav)}
      placeBreadcrumbs={(trail) => createPortal(trail, breadcrumbSlot)}
      placeDrawerSections={(links) => createPortal(links, drawerSections)}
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
