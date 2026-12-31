import { StrictMode } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { reportCaughtBrowserError } from "@shepherdjerred/errors-config/browser";
import "@shepherdjerred/storm-theme/styles.css";
import "@shepherdjerred/storm-theme/site.css";
import "@shepherdjerred/storm-theme/browser";
import {
  closeStormDrawer,
  requireElement,
  startStormPage,
} from "@shepherdjerred/storm-stats/web/start-page.ts";
import { App } from "./app.tsx";
import "./styles/tokens.css";
import "./styles/layout.css";
import "./styles/components.css";
import "./styles/domains.css";

startStormPage();
const subNav = requireElement(".stormSiteSubNav");
const breadcrumbSlot = requireElement("[data-stats-breadcrumbs]");
const pageHeaderSlot = requireElement("[data-stats-page-header]");
// The theme lists the public stats sections under the drawer's Stats row.
const drawerSections = requireElement(
  ".stormSiteDrawer .stormSiteDrawerSub:has(> a[data-storm-section])",
);

createRoot(requireElement("#root"), {
  onCaughtError: reportCaughtBrowserError,
}).render(
  <StrictMode>
    <App
      placeSectionNav={(nav) => createPortal(nav, subNav)}
      placeBreadcrumbs={(trail) => createPortal(trail, breadcrumbSlot)}
      drawerSections={drawerSections}
      pageHeaderSlot={pageHeaderSlot}
      closeDrawer={closeStormDrawer}
    />
  </StrictMode>,
);
