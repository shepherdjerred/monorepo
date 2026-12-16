import { useMemo, type ReactNode } from "react";
import { CommandIcon } from "lucide-react";
import {
  ConsoleCommandPalette,
  ConsoleShell,
  createCommandPaletteStore,
  SidebarGroup,
  SidebarItem,
  type PaletteSections,
  type SidebarLinkProps,
  type ThemeStore,
} from "@shepherdjerred/console-ui";
import {
  hubFederatedSearch,
  useHubRailStatus,
} from "@shepherdjerred/console-client";
import {
  CONSOLE_LINKS,
  PLATFORM_SURFACES,
} from "@shepherdjerred/ops-model/tool-links.ts";
import {
  KIND_FILTER_OPTIONS,
  type KindCounts,
  type KindFilter,
} from "./directory-sections.tsx";

const CURRENT_APP = { label: "Go links", mark: "G" } as const;
const PALETTE_LABEL = "Search Go links and platform";
const paletteStore = createCommandPaletteStore();
const APPS = CONSOLE_LINKS.map(({ label, url, group }) => ({
  label,
  url,
  group,
}));

type DirectoryNavProps = {
  readonly counts: KindCounts;
  readonly shortcutCount: number;
  readonly kindFilter: KindFilter;
  readonly onKindFilterChange: (next: KindFilter) => void;
};

/** An in-page link that runs `action` and, on a phone, shuts the drawer. */
function actionLink(action: () => void, close: (() => void) | undefined) {
  return function renderLink({
    href,
    className,
    "aria-current": ariaCurrent,
    children,
  }: SidebarLinkProps) {
    return (
      <a
        href={href}
        className={className}
        aria-current={ariaCurrent}
        onClick={(event) => {
          event.preventDefault();
          action();
          close?.();
        }}
      >
        {children}
      </a>
    );
  };
}

/** The sources as a filter, then the shortcut reference. */
function DirectoryNav({
  counts,
  shortcutCount,
  kindFilter,
  onKindFilterChange,
  close,
}: DirectoryNavProps & { readonly close: (() => void) | undefined }) {
  return (
    <>
      <SidebarGroup label="Sources">
        {KIND_FILTER_OPTIONS.map((option) => (
          <SidebarItem
            key={option.value}
            href="#links"
            label={option.label}
            icon={option.icon}
            count={counts[option.value]}
            current={kindFilter === option.value}
            renderLink={actionLink(() => {
              onKindFilterChange(option.value);
            }, close)}
          />
        ))}
      </SidebarGroup>
      {shortcutCount > 0 && (
        <SidebarGroup label="Reference">
          <SidebarItem
            href="#shortcuts"
            label="Shortcuts"
            icon={CommandIcon}
            count={shortcutCount}
            renderLink={({ href, className, children }: SidebarLinkProps) => (
              <a href={href} className={className} onClick={close}>
                {children}
              </a>
            )}
          />
        </SidebarGroup>
      )}
    </>
  );
}

function makeDirectoryNav(
  nav: DirectoryNavProps,
): (close?: () => void) => React.JSX.Element {
  return (close) => <DirectoryNav {...nav} close={close} />;
}

/** The app frame: sidebar and phone drawer share the one declared nav. */
export function GolinkShell({
  theme,
  children,
  ...nav
}: DirectoryNavProps & {
  readonly theme: ThemeStore;
  readonly children: ReactNode;
}) {
  const railStatus = useHubRailStatus();
  const { onKindFilterChange } = nav;
  const localSections = useMemo<PaletteSections<undefined>>(
    () => [
      {
        heading: "Filter sources",
        items: KIND_FILTER_OPTIONS.map((option) => ({
          id: `golink:filter:${option.value}`,
          label: `Show ${option.label}`,
          icon: option.icon,
          run: () => {
            onKindFilterChange(option.value);
          },
        })),
      },
    ],
    [onKindFilterChange],
  );
  return (
    <>
      <ConsoleCommandPalette
        store={paletteStore}
        currentAppId="golink"
        surfaces={PLATFORM_SURFACES}
        theme={theme}
        localSections={localSections}
        fetchSearch={hubFederatedSearch}
        label={PALETTE_LABEL}
      />
      <ConsoleShell
        app={CURRENT_APP}
        currentAppId="golink"
        apps={APPS}
        surfaces={PLATFORM_SURFACES}
        {...(railStatus === undefined ? {} : { railStatus })}
        theme={theme}
        navLabel="Go links"
        palette={{ store: paletteStore, label: PALETTE_LABEL }}
        nav={makeDirectoryNav(nav)}
      >
        {children}
      </ConsoleShell>
    </>
  );
}
