import type { AnyRouter } from "@tanstack/react-router";
import { reportCaughtBrowserError } from "@shepherdjerred/errors-config/browser";
import {
  matchNextPage,
  nextPageTitle,
} from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import {
  formatDocumentTitle,
  staticPageTitle,
} from "@shepherdjerred/storm-stats/shared/routes.ts";
import { isSitePage } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { isPlainPrimaryClick } from "@shepherdjerred/storm-stats/web/plain-click.ts";
import {
  closeStormDrawer,
  requireElement,
} from "@shepherdjerred/storm-stats/web/start-page.ts";
import { EVENTS_TAB, sectionOfPage } from "./sections.ts";

/** The phone menu's list of this site's sections. */
export function drawerSectionList(): HTMLElement {
  return requireElement(".stormSiteDrawerSub:has(> a[data-storm-section])");
}

function setCurrent(link: Element, current: boolean): void {
  if (current) link.setAttribute("aria-current", "page");
  else link.removeAttribute("aria-current");
}

/** Marks the current tab and section in the header and the phone menu. */
function markCurrent(header: HTMLElement, pathname: string): void {
  const section = sectionOfPage(matchNextPage(pathname)?.id)?.id;
  for (const link of header.querySelectorAll<HTMLElement>(
    "a[data-storm-section]",
  ))
    // Staff links are pages of their own, in no section.
    setCurrent(
      link,
      link.dataset["stormSection"] === section ||
        link.getAttribute("href") === pathname,
    );
  // The Stats tab itself; every page but the Events tab's is under it.
  for (const tab of header.querySelectorAll(
    '.stormSiteNav a[href="/"], .stormSiteDrawerRow a[href="/"]',
  ))
    setCurrent(tab, section !== EVENTS_TAB.id);
}

/** Opens this site's pages from the header without a page load. */
function followLink(router: AnyRouter, event: MouseEvent): void {
  const link =
    event.target instanceof Element ? event.target.closest("a") : null;
  const href = link?.getAttribute("href") ?? "";
  if (link === null || !isSitePage(href) || !isPlainPrimaryClick(event)) return;
  event.preventDefault();
  Promise.resolve(router.navigate({ href })).catch(reportCaughtBrowserError);
  if (link.closest("dialog") !== null) closeStormDrawer();
}

/** Names that pages learned after loading, by their address's path. */
const learnedTitles = new Map<string, string>();

/**
 * Titles a page about one thing once its data says what it is called. A null
 * name is a thing that doesn't exist.
 */
export function learnPageTitle(pathname: string, name: string | null): void {
  const group = matchNextPage(pathname)?.title.split(" · ").at(1);
  const title =
    name === null
      ? staticPageTitle("not-found")
      : [name, group].filter((part) => part !== undefined).join(" · ");
  learnedTitles.set(pathname, title);
  document.title = formatDocumentTitle(title);
}

/**
 * Drives the static HTML parts, which exist before React: header links, marks
 * and the document title. A new page takes the focus, as a page load would.
 */
export function connectStaticChrome(router: AnyRouter): void {
  const header = requireElement(".stormSitePageHeader");
  header.addEventListener("click", (event) => {
    followLink(router, event);
  });
  router.subscribe("onResolved", ({ fromLocation, toLocation }) => {
    const { pathname } = toLocation;
    markCurrent(header, pathname);
    document.title = formatDocumentTitle(
      learnedTitles.get(pathname) ?? nextPageTitle(pathname),
    );
    if (fromLocation !== undefined && fromLocation.pathname !== pathname)
      requireElement("#storm-content").focus({ preventScroll: true });
  });
}
