import type { StarlightRouteData } from "@astrojs/starlight/route-data";

type SidebarEntry = StarlightRouteData["sidebar"][number];

export interface Breadcrumb {
  label: string;
  href: string;
}

const ROOT: Breadcrumb = { label: "Docs", href: "/" };

/** A sidebar group has no page of its own, so its crumb opens its first page. */
function firstHref(entries: readonly SidebarEntry[], group: string): string {
  const first = entries[0];
  if (first === undefined) throw new Error(`Sidebar group "${group}" is empty`);
  return first.type === "link"
    ? first.href
    : firstHref(first.entries, first.label);
}

/** The groups above the current sidebar link, or undefined if it is absent. */
function findAncestors(
  entries: readonly SidebarEntry[],
  ancestors: readonly Breadcrumb[],
): Breadcrumb[] | undefined {
  for (const entry of entries) {
    if (entry.type === "link") {
      if (entry.isCurrent) return [...ancestors];
      continue;
    }
    const found = findAncestors(entry.entries, [
      ...ancestors,
      { label: entry.label, href: firstHref(entry.entries, entry.label) },
    ]);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * The forum-style trail for a docs page: its ancestors only, "Docs" and then
 * the sidebar groups that hold the page. The page title below names the
 * current page. Pages outside the sidebar, including the not-found page, sit
 * directly under "Docs"; the docs home has no ancestors and no trail.
 *
 * A group crumb opens the group's first page, so it is dropped when that is
 * the current page or an earlier crumb's page ("Start here" opens "/", the
 * same page as "Docs"). "Docs" itself is never dropped.
 */
export function docsBreadcrumbs(
  route: Pick<StarlightRouteData, "sidebar">,
  pathname: string,
): Breadcrumb[] {
  if (pathname === ROOT.href) return [];
  const ancestors = findAncestors(route.sidebar, [ROOT]) ?? [ROOT];
  const seen = new Set([pathname]);
  return ancestors.filter((crumb) => {
    if (seen.has(crumb.href)) return false;
    seen.add(crumb.href);
    return true;
  });
}
