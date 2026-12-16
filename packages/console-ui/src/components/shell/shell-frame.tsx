import type { ReactNode } from "react";
import type { PageType } from "@shepherdjerred/console-ui/page-type.ts";

export type ShellFrameProps = {
  /** Optional 48px Option A platform rail rendered to the left of the sidebar. */
  readonly rail?: ReactNode;
  /** Usually a `<Sidebar>`; hidden below 900px, where the app supplies its own top bar. */
  readonly sidebar: ReactNode;
  /** Collapses the 212px app sidebar while keeping the 48px platform rail visible. */
  readonly sidebarCollapsed?: boolean;
  /** Preserves workspace full-bleed mode (e.g. Artifacts boards). */
  readonly pageType?: PageType;
  readonly children: ReactNode;
};

/**
 * The page frame: optional 48px platform rail + collapsible 212px app sidebar
 * beside an inset content panel. The document scrolls, never the panel, so
 * page-height measurements see the content.
 */
export function ShellFrame({
  rail,
  sidebar,
  sidebarCollapsed = false,
  pageType,
  children,
}: ShellFrameProps): React.JSX.Element {
  return (
    <div
      className="ui-shell"
      data-has-rail={rail === undefined ? undefined : "true"}
      data-sidebar-collapsed={sidebarCollapsed ? "true" : undefined}
      data-page-type={pageType}
    >
      {rail}
      {sidebar}
      <div className="ui-panel">{children}</div>
    </div>
  );
}
