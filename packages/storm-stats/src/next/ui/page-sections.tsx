import { useLocation } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Picture } from "./picture.tsx";
import { SiteLink } from "./site-link.tsx";

const SIDE_PICTURE_SIZE = 18;

export type PageSection = {
  /** Also the fragment that opens it: `/adventure#shards`. */
  readonly id: string;
  readonly label: string;
  /** The file of its picture in the side list (see `Picture`). */
  readonly picture?: string;
};

/** The section the address's fragment names, or null for the whole page. */
export function useCurrentSection<const Section extends PageSection>(
  sections: readonly Section[],
): Section | null {
  const hash = useLocation({ select: (location) => location.hash });
  return sections.find(({ id }) => id === hash) ?? null;
}

export type SideLink = {
  readonly href: string;
  readonly label: string;
  /** At the end of the row, such as a town's size. */
  readonly value?: ReactNode;
  /** The file of its picture (see `Picture`). */
  readonly picture?: string | undefined;
  /** Decorative, for anything but a picture file. */
  readonly icon?: ReactNode;
  /** Keeps a list's link current on the pages below it. */
  readonly current?: boolean;
};

export type SideGroup = {
  readonly label?: string;
  readonly links: readonly SideLink[];
};

/**
 * Links to a page's sections, headed by one to the whole page. `everything` is
 * that link's label, or its label and picture.
 */
export function sectionGroup(
  path: string,
  sections: readonly PageSection[],
  everything: string | Omit<PageSection, "id"> = "Everything",
): SideGroup {
  return {
    links: [
      {
        href: path,
        ...(typeof everything === "string"
          ? { label: everything }
          : everything),
      },
      ...sections.map(({ id, label, picture }) => ({
        href: `${path}#${id}`,
        label,
        picture,
      })),
    ],
  };
}

/**
 * Keeps the current link in view in the phone's row, which scrolls sideways.
 * Only the row moves: `scrollIntoView` could move the page too.
 */
function revealCurrent(nav: HTMLElement) {
  let shown: string | null = null;
  const reveal = () => {
    const current = nav.querySelector("a[aria-current]");
    const href = current?.getAttribute("href") ?? null;
    // Once per section, so a list that updates leaves the reader's place alone.
    if (current === null || href === shown) return;
    shown = href;
    const row = nav.getBoundingClientRect();
    const link = current.getBoundingClientRect();
    if (link.left >= row.left && link.right <= row.right) return;
    nav.scrollLeft += link.left - row.left - (row.width - link.width) / 2;
  };
  // The row may get its narrow layout, or a new width, after the first look.
  let width: number | null = null;
  const resized = new ResizeObserver(() => {
    const next = nav.getBoundingClientRect().width;
    if (next !== width) shown = null;
    width = next;
    reveal();
  });
  resized.observe(nav);
  const observer = new MutationObserver(reveal);
  observer.observe(nav, {
    subtree: true,
    childList: true,
    attributeFilter: ["aria-current"],
  });
  return () => {
    resized.disconnect();
    observer.disconnect();
  };
}

/**
 * A page's content with its list of sections beside it. Below 900px the list
 * is a row of words above the content, scrolled to the current one.
 *
 * Pass the page's `PageHeader` as `header`: it is as wide as the content, with
 * the list level with it, and comes before the row on a phone.
 */
export function SideNavLayout({
  title,
  header,
  groups,
  children,
}: {
  readonly title: string;
  readonly header?: ReactNode;
  readonly groups: readonly SideGroup[];
  readonly children: ReactNode;
}) {
  return (
    <div className="statsSideLayout">
      {header === undefined ? null : (
        <div className="statsSideHeader">{header}</div>
      )}
      <nav
        ref={revealCurrent}
        className="stormPanel statsSideNav"
        aria-label={`${title} sections`}
      >
        <h2 aria-hidden="true">{title}</h2>
        {groups.map((group, index) => (
          <div key={group.label ?? String(index)} className="statsSideGroup">
            {group.label === undefined ? null : <h3>{group.label}</h3>}
            <ul>
              {group.links.map((link) => (
                <li key={link.href}>
                  <SiteLink
                    href={link.href}
                    {...(link.current === true
                      ? { "aria-current": "true" }
                      : {})}
                  >
                    {link.picture === undefined ? null : (
                      <Picture file={link.picture} size={SIDE_PICTURE_SIZE} />
                    )}
                    {link.icon === undefined ? null : (
                      <span className="stormIcon" aria-hidden="true">
                        {link.icon}
                      </span>
                    )}
                    <span>{link.label}</span>
                    {link.value === undefined ? null : <b>{link.value}</b>}
                  </SiteLink>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <div className="statsSideContent">{children}</div>
    </div>
  );
}
