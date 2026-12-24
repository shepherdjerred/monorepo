import { ExternalLinkIcon, LayoutGridIcon, PanelLeftIcon } from "lucide-react";
import { useState } from "react";
import { Popover } from "@shepherdjerred/console-ui/components/overlays/popover.tsx";
import { useSwitcherConsoles } from "@shepherdjerred/console-ui/components/shell/hidden-consoles.ts";
import {
  DEFAULT_PLATFORM_SURFACES,
  type OperatorConsoleSurface,
  type PlatformSurfaces,
} from "@shepherdjerred/console-ui/components/shell/platform-surfaces-data.ts";
import {
  hostDisplayName,
  resolvePlatformIcon,
  type RailStatusMap,
} from "@shepherdjerred/console-ui/components/shell/platform-surfaces.ts";
import { THEME_ICON } from "@shepherdjerred/console-ui/icons.ts";
import {
  nextThemePreference,
  type ThemeStore,
} from "@shepherdjerred/console-ui/theme.ts";

export type PlatformRailProps = {
  /** Active operator console id (e.g. `"hub"`, `"tracker"`, `"delivery"`). */
  readonly currentAppId: string;
  /** Platform surface inventory; defaults to `DEFAULT_PLATFORM_SURFACES`. */
  readonly surfaces?: PlatformSurfaces;
  /** Theme store synced across `*.tailnet-1a49.ts.net`. */
  readonly theme: ThemeStore;
  /** Whether the adjacent 212px app sidebar is collapsed. */
  readonly sidebarCollapsed: boolean;
  /** Toggles the adjacent 212px app sidebar (`[` shortcut). */
  readonly onToggleSidebar: () => void;
  /** Optional non-blocking status dots keyed by console id. */
  readonly railStatus?: RailStatusMap;
  /** Total service count shown in the All-consoles popover footer (default 42). */
  readonly totalServiceCount?: number;
};

function railTitle(
  console: OperatorConsoleSurface,
  statusLabel?: string,
): string {
  const host = hostDisplayName(console.host);
  return statusLabel === undefined
    ? `${console.label} (${host})`
    : `${console.label} (${host}) · ${statusLabel}`;
}

/**
 * Option A left 48px persistent platform rail (`<nav aria-label="Platform consoles">`):
 * Hub `H` mark, 1px hairline divider, 5 pinned primary consoles, `All` overflow
 * popover grouped into Consoles (15) / Personal (2) / Tools (8) + Hub's
 * All Services directory, and a sticky footer with sidebar collapse (`[`) and
 * cross-origin theme toggle.
 */
export function PlatformRail({
  currentAppId,
  surfaces = DEFAULT_PLATFORM_SURFACES,
  theme,
  sidebarCollapsed,
  onToggleSidebar,
  railStatus,
  totalServiceCount = 42,
}: PlatformRailProps): React.JSX.Element {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const preference = theme.useThemePreference();
  const nextTheme = nextThemePreference(preference);
  const ThemeIcon = THEME_ICON[preference];

  const consoles = useSwitcherConsoles(surfaces);
  const primaryConsoles = consoles.filter((entry) => entry.primaryRail);
  const hubConsole = primaryConsoles[0];
  const pinnedConsoles = primaryConsoles.slice(1);
  const hubHost = (
    hubConsole?.host ?? "https://hub.tailnet-1a49.ts.net"
  ).replace(/\/+$/u, "");
  const consoleCount = consoles.length;
  const personalCount = surfaces.personalApps.length;
  const toolCount = surfaces.externalTools.length;

  const renderPrimaryTile = (
    entry: OperatorConsoleSurface,
    isHub: boolean,
  ): React.JSX.Element => {
    const Icon = resolvePlatformIcon(entry.icon);
    const active = entry.id === currentAppId;
    const status = railStatus?.[entry.id];
    const showDot =
      status !== undefined &&
      (status.tone === "error" || status.tone === "warning");
    return (
      <a
        key={entry.id}
        href={entry.host}
        className="ui-rail-btn"
        aria-label={
          status?.label === undefined
            ? entry.label
            : `${entry.label} (${status.label})`
        }
        aria-current={active ? "page" : undefined}
        title={railTitle(entry, status?.label)}
      >
        {isHub ? (
          <span className="ui-rail-mark" aria-hidden="true">
            {entry.mark}
          </span>
        ) : (
          <Icon aria-hidden="true" />
        )}
        {showDot ? (
          <span
            className="ui-rail-dot"
            data-sev={status.tone}
            aria-hidden="true"
          />
        ) : null}
      </a>
    );
  };

  return (
    <nav className="ui-rail" aria-label="Platform consoles">
      {hubConsole === undefined ? null : renderPrimaryTile(hubConsole, true)}
      <span className="ui-rail-sep" aria-hidden="true" />
      {pinnedConsoles.map((entry) => renderPrimaryTile(entry, false))}

      <Popover
        open={popoverOpen}
        onOpenChange={setPopoverOpen}
        side="right"
        align="start"
        size="lg"
        modal
        label="All platform consoles and tools"
        trigger={
          <button
            type="button"
            className="ui-rail-btn"
            aria-label={`All ${String(consoleCount)} consoles`}
            title={`All ${String(consoleCount)} consoles`}
          >
            <LayoutGridIcon aria-hidden="true" />
          </button>
        }
      >
        <div className="ui-rail-popover">
          <div className="ui-rail-pop-section">
            <p className="ui-rail-pop-heading">
              Consoles ({String(consoleCount)})
            </p>
            <div className="ui-rail-pop-grid">
              {consoles.map((entry) => {
                const active = entry.id === currentAppId;
                const status = railStatus?.[entry.id];
                const showDot =
                  status !== undefined &&
                  (status.tone === "error" || status.tone === "warning");
                return (
                  <a
                    key={entry.id}
                    href={entry.host}
                    className="ui-rail-pop-link"
                    aria-current={active ? "page" : undefined}
                    title={railTitle(entry, status?.label)}
                    onClick={() => {
                      setPopoverOpen(false);
                    }}
                  >
                    <span className="ui-rail-pop-mark" aria-hidden="true">
                      {entry.mark}
                    </span>
                    <span className="ui-rail-pop-label">{entry.label}</span>
                    {showDot ? (
                      <span
                        className="ui-rail-dot ui-rail-dot-inline"
                        data-sev={status.tone}
                        aria-hidden="true"
                      />
                    ) : null}
                  </a>
                );
              })}
            </div>
          </div>

          <div className="ui-rail-pop-section">
            <p className="ui-rail-pop-heading">
              Personal ({String(personalCount)})
            </p>
            <div className="ui-rail-pop-grid">
              {surfaces.personalApps.map((entry) => (
                <a
                  key={entry.id}
                  href={entry.host}
                  className="ui-rail-pop-link"
                  title={`${entry.label} (${hostDisplayName(entry.host)})`}
                  onClick={() => {
                    setPopoverOpen(false);
                  }}
                >
                  <span className="ui-rail-pop-mark" aria-hidden="true">
                    {entry.mark}
                  </span>
                  <span className="ui-rail-pop-label">{entry.label}</span>
                </a>
              ))}
            </div>
          </div>

          <div className="ui-rail-pop-section">
            <p className="ui-rail-pop-heading">Tools ({String(toolCount)})</p>
            <div className="ui-rail-pop-grid">
              {surfaces.externalTools.map((entry) => (
                <a
                  key={entry.id}
                  href={entry.host}
                  className="ui-rail-pop-link"
                  target="_blank"
                  rel="noreferrer"
                  title={`${entry.label} (${hostDisplayName(entry.host)})`}
                  onClick={() => {
                    setPopoverOpen(false);
                  }}
                >
                  <span className="ui-rail-pop-label">{entry.label}</span>
                  <ExternalLinkIcon
                    className="ui-rail-pop-ext"
                    aria-hidden="true"
                  />
                </a>
              ))}
            </div>
          </div>

          <div className="ui-rail-pop-footer">
            <a
              href={`${hubHost}/services`}
              className="ui-rail-pop-all"
              onClick={() => {
                setPopoverOpen(false);
              }}
            >
              <span>All {String(totalServiceCount)} Services</span>
              <ExternalLinkIcon
                className="ui-rail-pop-ext"
                aria-hidden="true"
              />
            </a>
          </div>
        </div>
      </Popover>

      <div className="ui-rail-foot">
        <button
          type="button"
          className="ui-rail-btn"
          aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-expanded={!sidebarCollapsed}
          aria-keyshortcuts="["
          title={
            sidebarCollapsed ? "Expand sidebar ([)" : "Collapse sidebar ([)"
          }
          onClick={onToggleSidebar}
        >
          <PanelLeftIcon aria-hidden="true" />
        </button>
        <button
          type="button"
          className="ui-rail-btn"
          aria-label={`Theme: ${preference}. Switch to ${nextTheme}.`}
          title={`Theme: ${preference}`}
          onClick={() => {
            theme.setThemePreference(nextTheme);
          }}
        >
          <ThemeIcon aria-hidden="true" />
        </button>
      </div>
    </nav>
  );
}
