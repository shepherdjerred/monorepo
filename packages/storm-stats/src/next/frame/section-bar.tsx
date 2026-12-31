import type { SiteSection } from "@shepherdjerred/storm-theme/navigation";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";

/**
 * Narrow windows scroll the bar. This keeps the current link in view without
 * moving the page.
 */
function keepInView(link: HTMLElement | null): void {
  const strip = link?.closest("nav");
  if (link === null || strip === null || strip === undefined) return;
  const outer = strip.getBoundingClientRect();
  const inner = link.getBoundingClientRect();
  if (inner.right > outer.right) strip.scrollLeft += inner.right - outer.right;
  else if (inner.left < outer.left) strip.scrollLeft -= outer.left - inner.left;
}

/** The links under the shared header. Phones list them in the menu instead. */
export function SectionBar({
  label,
  sections,
  staff,
  current,
}: {
  readonly label: string;
  readonly sections: readonly SiteSection[];
  readonly staff: readonly SiteSection[];
  readonly current: string | null;
}) {
  const link = ({ id, title, href }: SiteSection) => (
    <li key={id}>
      <SiteLink
        href={href}
        {...(id === current && { "aria-current": "page", ref: keepInView })}
      >
        {title}
      </SiteLink>
    </li>
  );
  return (
    <nav aria-label={label} className="statsSectionBar stormSiteInner">
      <ul>{sections.map((section) => link(section))}</ul>
      {staff.length === 0 ? null : (
        <ul aria-label="Staff">{staff.map((section) => link(section))}</ul>
      )}
    </nav>
  );
}
