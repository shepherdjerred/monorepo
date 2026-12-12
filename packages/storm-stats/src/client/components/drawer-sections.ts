import { useEffect } from "react";
import {
  navigate,
  type AppRoute,
} from "@shepherdjerred/storm-stats/client/router.ts";
import { isPlainPrimaryClick } from "@shepherdjerred/storm-stats/client/components/spa-link.tsx";
import {
  PUBLIC_SECTIONS,
  STAFF_SECTIONS,
  MODERATION_SECTION,
  type SectionLink,
} from "@shepherdjerred/storm-stats/client/sections.ts";

const SECTIONS_BY_ID = new Map<string, SectionLink>(
  [...PUBLIC_SECTIONS, ...STAFF_SECTIONS, MODERATION_SECTION].map((section) => [
    section.id,
    section,
  ]),
);

function sectionOf(link: HTMLAnchorElement): SectionLink {
  const id = link.dataset["stormSection"] ?? "";
  const section = SECTIONS_BY_ID.get(id);
  if (section === undefined) {
    throw new Error(`The drawer lists an unknown stats section "${id}"`);
  }
  return section;
}

/** The theme's section link markup (renderSiteNavigation's `sections`). */
function sectionAnchor(section: SectionLink): HTMLAnchorElement {
  const link = document.createElement("a");
  link.href = section.href;
  link.dataset["stormSection"] = section.id;
  link.textContent = section.label;
  return link;
}

/**
 * Drives the section list the theme renders under the drawer's Stats row.
 * The shared HTML names only the public sections, so the staff ones are
 * added here for staff viewers. Marks the current section and follows a
 * plain click in-app, then calls `onNavigate` (which closes the drawer).
 */
export function useDrawerSections(
  list: HTMLElement | null,
  route: AppRoute,
  {
    isStaff,
    canViewModeration,
  }: { readonly isStaff: boolean; readonly canViewModeration: boolean },
  onNavigate: () => void,
): void {
  useEffect(() => {
    if (list === null || !isStaff) {
      return;
    }
    const added = STAFF_SECTIONS.map((section) => sectionAnchor(section));
    list.append(...added);
    return () => {
      for (const link of added) {
        link.remove();
      }
    };
  }, [list, isStaff]);

  useEffect(() => {
    if (list === null || !canViewModeration) return;
    const link = sectionAnchor(MODERATION_SECTION);
    list.append(link);
    return () => {
      link.remove();
    };
  }, [list, canViewModeration]);

  useEffect(() => {
    if (list === null) {
      return;
    }
    for (const link of list.querySelectorAll<HTMLAnchorElement>(
      "a[data-storm-section]",
    )) {
      if (sectionOf(link).current(route)) {
        link.setAttribute("aria-current", "page");
      } else {
        link.removeAttribute("aria-current");
      }
    }
  }, [list, route, isStaff, canViewModeration]);

  useEffect(() => {
    if (list === null) {
      return;
    }
    const follow = (event: MouseEvent): void => {
      const link =
        event.target instanceof Element
          ? event.target.closest<HTMLAnchorElement>("a[data-storm-section]")
          : null;
      if (link === null || !isPlainPrimaryClick(event)) {
        return;
      }
      event.preventDefault();
      navigate(sectionOf(link).href);
      onNavigate();
    };
    list.addEventListener("click", follow);
    return () => {
      list.removeEventListener("click", follow);
    };
  }, [list, onNavigate]);
}
