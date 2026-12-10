import type { StarlightRouteData } from "@astrojs/starlight/route-data";

type SidebarEntry = StarlightRouteData["sidebar"][number];

export interface Breadcrumb {
  label: string;
  href: string;
  current: boolean;
}

const ROOT: Breadcrumb = { label: "Docs", href: "/", current: false };

/** A sidebar group has no page of its own, so its crumb opens its first page. */
function firstHref(entries: readonly SidebarEntry[], group: string): string {
  const first = entries[0];
  if (first === undefined) throw new Error(`Sidebar group "${group}" is empty`);
  return first.type === "link"
    ? first.href
    : firstHref(first.entries, first.label);
}

function findTrail(
  entries: readonly SidebarEntry[],
  ancestors: readonly Breadcrumb[],
): Breadcrumb[] | undefined {
  for (const entry of entries) {
    if (entry.type === "link") {
      if (entry.isCurrent)
        return [
          ...ancestors,
          { label: entry.label, href: entry.href, current: true },
        ];
      continue;
    }
    const trail = findTrail(entry.entries, [
      ...ancestors,
      {
        label: entry.label,
        href: firstHref(entry.entries, entry.label),
        current: false,
      },
    ]);
    if (trail !== undefined) return trail;
  }
  return undefined;
}

/**
 * The forum-style trail for a docs page: "Docs", then the sidebar groups that
 * hold the page, then the page itself. Pages outside the sidebar sit directly
 * under "Docs". The not-found page names no current page, like the forum's
 * error page, and the docs home has no trail.
 */
export function docsBreadcrumbs(
  route: Pick<StarlightRouteData, "entry" | "sidebar">,
  pathname: string,
): Breadcrumb[] {
  if (pathname === ROOT.href) return [];
  if (route.entry.id === "404") return [ROOT];
  return (
    findTrail(route.sidebar, [ROOT]) ?? [
      ROOT,
      { label: route.entry.data.title, href: pathname, current: true },
    ]
  );
}
