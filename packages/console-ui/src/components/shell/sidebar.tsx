import { useId, type ReactNode } from "react";

export type SidebarProps = {
  /** The row above the navigation: app title/slug header and optional actions. */
  readonly top?: ReactNode;
  /** Full-width search / ⌘K trigger placed directly beneath the header. */
  readonly search?: ReactNode;
  /** `<SidebarGroup>`s. */
  readonly children: ReactNode;
  /** Pinned to the bottom of the sidebar. */
  readonly footer?: ReactNode;
  readonly navLabel?: string;
  /** Names the `<aside>` landmark, usually the app's name. */
  readonly label?: string;
};

export function Sidebar({
  top,
  search,
  children,
  footer,
  navLabel = "Primary",
  label,
}: SidebarProps): React.JSX.Element {
  return (
    <aside className="ui-side" aria-label={label}>
      {top === undefined ? null : <div className="ui-side-top">{top}</div>}
      {search}
      <nav className="ui-nav" aria-label={navLabel}>
        {children}
      </nav>
      {footer === undefined ? null : (
        <div className="ui-side-foot">{footer}</div>
      )}
    </aside>
  );
}

export type SidebarGroupProps = {
  readonly label: string;
  /** `<SidebarItem>`s. */
  readonly children: ReactNode;
};

export function SidebarGroup({
  label,
  children,
}: SidebarGroupProps): React.JSX.Element {
  const labelId = useId();
  return (
    <div className="ui-nav-group">
      <p className="ui-nav-label" id={labelId}>
        {label}
      </p>
      <ul className="ui-nav-list" aria-labelledby={labelId}>
        {children}
      </ul>
    </div>
  );
}
