import { useEffect } from "react";
import {
  navigate,
  type AppRoute,
} from "@shepherdjerred/storm-stats/client/router.ts";
import { isPlainPrimaryClick } from "@shepherdjerred/storm-stats/client/components/spa-link.tsx";
import {
  PUBLIC_SECTIONS,
  STAFF_SECTIONS,
  type SectionLink,
} from "@shepherdjerred/storm-stats/client/sections.ts";

const SECTIONS_BY_ID = new Map<string, SectionLink>(
  [...PUBLIC_SECTIONS, ...STAFF_SECTIONS].map((section) => [
    section.id,
    section,
  ]),
);
const STAFF_IDS = new Set(STAFF_SECTIONS.map((section) => section.id));

function sectionOf(link: HTMLAnchorElement): SectionLink {
  const id = link.dataset["stormSection"] ?? "";
  const section = SECTIONS_BY_ID.get(id);
  if (section === undefined) {
    throw new Error(`The drawer lists an unknown stats section "${id}"`);
  }
  return section;
}

/**
 * Drives the section links the theme renders under the drawer's Stats row
 * (renderSiteNavigation's `sections`): marks the current section, shows the
 * staff sections only to staff, and follows a link in-app, then calls
 * `onNavigate` (which closes the drawer).
 */
export function useDrawerSectionLinks(
  links: readonly HTMLAnchorElement[],
  route: AppRoute,
  isStaff: boolean,
  onNavigate: () => void,
): void {
  useEffect(() => {
    for (const link of links) {
      const section = sectionOf(link);
      link.hidden = STAFF_IDS.has(section.id) && !isStaff;
      if (section.current(route)) {
        link.setAttribute("aria-current", "page");
      } else {
        link.removeAttribute("aria-current");
      }
    }
  }, [links, route, isStaff]);

  useEffect(() => {
    const follow = (event: MouseEvent): void => {
      if (
        !isPlainPrimaryClick(event) ||
        !(event.currentTarget instanceof HTMLAnchorElement)
      ) {
        return;
      }
      event.preventDefault();
      navigate(sectionOf(event.currentTarget).href);
      onNavigate();
    };
    for (const link of links) {
      link.addEventListener("click", follow);
    }
    return () => {
      for (const link of links) {
        link.removeEventListener("click", follow);
      }
    };
  }, [links, onNavigate]);
}
