import type { BreadcrumbTrail } from "@shepherdjerred/storm-stats/client/sections.ts";
import { SpaLink } from "./spa-link.tsx";

/**
 * The shared theme's `.stormSiteBreadcrumbs` trail (storm-theme README):
 * ancestors in order, the current page last with aria-current. The theme
 * draws the separators.
 */
export function Breadcrumbs({ trail }: { readonly trail: BreadcrumbTrail }) {
  return (
    <nav className="stormSiteBreadcrumbs" aria-label="Breadcrumb">
      <ol>
        {trail.ancestors.map((crumb) => (
          <li key={crumb.href}>
            <SpaLink href={crumb.href}>{crumb.label}</SpaLink>
          </li>
        ))}
        {trail.current === null ? null : (
          <li>
            <SpaLink href={trail.current.href} ariaCurrent="page">
              {trail.current.label}
            </SpaLink>
          </li>
        )}
      </ol>
    </nav>
  );
}
