import { useLocation } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { SiteLink } from "./site-link.tsx";

export type PageSection = {
  /** Also the fragment that opens it: `/adventure#shards`. */
  readonly id: string;
  readonly label: string;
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
  /** Decorative. */
  readonly icon?: ReactNode;
};

export type SideGroup = {
  readonly label?: string;
  readonly links: readonly SideLink[];
};

/** Links to a page's sections, headed by one to the whole page. */
export function sectionGroup(
  path: string,
  sections: readonly PageSection[],
  everything = "Everything",
): SideGroup {
  return {
    links: [
      { href: path, label: everything },
      ...sections.map(({ id, label }) => ({ href: `${path}#${id}`, label })),
    ],
  };
}

/**
 * A page's content with its list of sections beside it. Below 900px the list
 * is a row above the content.
 */
export function SideNavLayout({
  title,
  groups,
  children,
}: {
  readonly title: string;
  readonly groups: readonly SideGroup[];
  readonly children: ReactNode;
}) {
  return (
    <div className="statsSideLayout">
      <nav className="stormPanel statsSideNav" aria-label={`${title} sections`}>
        <h2 aria-hidden="true">{title}</h2>
        {groups.map((group, index) => (
          <div key={group.label ?? String(index)} className="statsSideGroup">
            {group.label === undefined ? null : <h3>{group.label}</h3>}
            <ul>
              {group.links.map(({ href, label, value, icon }) => (
                <li key={href}>
                  <SiteLink href={href}>
                    {icon === undefined ? null : (
                      <span className="stormIcon" aria-hidden="true">
                        {icon}
                      </span>
                    )}
                    <span>{label}</span>
                    {value === undefined ? null : <b>{value}</b>}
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
