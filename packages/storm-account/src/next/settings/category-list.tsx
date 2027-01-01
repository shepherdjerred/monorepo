import { useMemo, useSyncExternalStore } from "react";
import { SidebarBlock } from "#account/next/frame/chrome-parts.tsx";
import type { Category } from "./filter.ts";

/** Follows which of these sections is at the top of the window. */
function watchSections(ids: readonly string[]) {
  let current = ids[0];
  /** Above every section, where none of them is in the band. */
  const atTop = () => {
    const first = document.querySelector(`#${CSS.escape(ids[0] ?? "")}`);
    return first !== null && first.getBoundingClientRect().top > 0;
  };
  return {
    current: () => current,
    subscribe: (onChange: () => void) => {
      const onScreen = new Map<string, boolean>();
      // Only the band under the sticky header counts.
      const observer = new IntersectionObserver(
        (entries) => {
          for (const { target, isIntersecting } of entries)
            onScreen.set(target.id, isIntersecting);
          current =
            ids.find((id) => onScreen.get(id) === true) ??
            (atTop() ? ids[0] : current);
          onChange();
        },
        { rootMargin: "-60px 0px -65% 0px" },
      );
      for (const id of ids) {
        const section = document.querySelector(`#${CSS.escape(id)}`);
        if (section !== null) observer.observe(section);
      }
      return () => {
        observer.disconnect();
      };
    },
  };
}

/** The category at the top of the window. */
function useCurrentCategory(ids: readonly string[]): string | undefined {
  const key = ids.join(" ");
  const sections = useMemo(() => watchSections(key.split(" ")), [key]);
  return useSyncExternalStore(sections.subscribe, sections.current);
}

export function CategoryList({
  categories,
}: {
  readonly categories: readonly Category[];
}) {
  const current = useCurrentCategory(categories.map(({ id }) => id));
  return (
    <SidebarBlock title="Settings">
      <ul className="accountCategories">
        {categories.map(({ id, label }) => (
          <li key={id}>
            <a
              href={`#${id}`}
              aria-current={id === current ? "true" : undefined}
            >
              {label}
            </a>
          </li>
        ))}
      </ul>
    </SidebarBlock>
  );
}
