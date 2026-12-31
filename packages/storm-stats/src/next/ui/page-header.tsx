import { useLocation } from "@tanstack/react-router";
import type { ReactNode } from "react";
import {
  NEXT_PAGES,
  matchNextPage,
} from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { SiteLink } from "./site-link.tsx";

type ListPage = "events" | "perks" | "towns" | "items" | "players" | "worlds";

/** The list each single-item page belongs to. */
const PARENTS: ReadonlyMap<string, ListPage> = new Map([
  ["event", "events"],
  ["perk", "perks"],
  ["town", "towns"],
  ["item", "items"],
  ["player", "players"],
  ["world", "worlds"],
]);

/** The page's title panel, with a trail to its list on a single-item page. */
export function PageHeader({
  title,
  children,
}: {
  /** Without one, the page's name from its address. */
  readonly title?: ReactNode;
  /** Beside the title, such as a filter or a count. */
  readonly children?: ReactNode;
}) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const page = matchNextPage(pathname);
  const parentId = PARENTS.get(page?.id ?? "");
  const parent = parentId === undefined ? undefined : NEXT_PAGES[parentId];
  return (
    <>
      {parent === undefined ? null : (
        <nav className="stormSiteBreadcrumbs" aria-label="Breadcrumb">
          <ol>
            <li>
              <SiteLink href={parent.path}>{parent.title}</SiteLink>
            </li>
          </ol>
        </nav>
      )}
      <div className="stormPanel statsPageHeader">
        <h1>{title ?? page?.name}</h1>
        {children}
      </div>
    </>
  );
}
