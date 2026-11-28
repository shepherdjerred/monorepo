import type { ReactNode } from "react";
import { HeaderBar } from "@shepherdjerred/console-ui";

/**
 * The route's single h1 in console-ui's header bar. Client navigations move
 * focus here so screen readers announce the new page; the document title
 * follows the heading. A page that replaces what was asked for, such as an
 * error, takes focus itself. `lead` is the parent page: a back link or
 * breadcrumb. `description` is the muted line under the bar.
 */
export function PageHeader({
  lead,
  title,
  description,
  actions,
  tabs,
  takeFocus = false,
}: {
  lead?: ReactNode;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  tabs?: ReactNode;
  takeFocus?: boolean;
}) {
  return (
    <div className="page-header" data-page-header>
      <title>{`${title} · Delivery`}</title>
      <HeaderBar
        lead={lead}
        title={title}
        titleId="main-heading"
        focusOnMount={takeFocus}
        tabs={tabs}
        actions={actions}
      />
      {description !== undefined && (
        <p className="page-lede" data-page-lede>
          {description}
        </p>
      )}
    </div>
  );
}
