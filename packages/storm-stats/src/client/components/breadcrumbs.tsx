import type { Crumb } from "@shepherdjerred/storm-stats/client/sections.ts";
import { SpaLink } from "./spa-link.tsx";

/**
 * The shared theme's `.stormSiteBreadcrumbs` trail (storm-theme README):
 * the page's ancestors in order, the immediate parent last. The page title
 * below names the current page, so the trail has no aria-current item. The
 * theme draws the chevrons.
 */
export function Breadcrumbs({ trail }: { readonly trail: readonly Crumb[] }) {
  return (
    <nav className="stormSiteBreadcrumbs" aria-label="Breadcrumb">
      <ol>
        {trail.map((crumb) => (
          <li key={crumb.href}>
            <SpaLink href={crumb.href}>{crumb.label}</SpaLink>
          </li>
        ))}
      </ol>
    </nav>
  );
}
