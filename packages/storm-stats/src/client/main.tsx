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
    />
  </StrictMode>,
);
