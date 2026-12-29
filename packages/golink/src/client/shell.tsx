import { useMemo, type ReactNode } from "react";
import { CommandIcon } from "lucide-react";
import {
  ConsoleCommandPalette,
  ConsoleShell,
  createCommandPaletteStore,
  ICONS,
  SidebarGroup,
  SidebarItem,
  ToastProvider,
  type PaletteCommand,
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
import type { LinkItem } from "#shared/contract.ts";
import {
  describeLinkKind,
  KIND_FILTER_OPTIONS,
  sourceKindIcon,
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

/** Builds Golink's local ⌘K command palette sections (shortlinks, actions, filters). */
export function buildGolinkPaletteSections(options: {
  readonly links: readonly LinkItem[];
  readonly writesEnabled: boolean;
  readonly onKindFilterChange: (next: KindFilter) => void;
  readonly onNewLink?: (() => void) | undefined;
}): PaletteSections<undefined> {
  const { links, writesEnabled, onKindFilterChange, onNewLink } = options;
  const sections: {
    readonly heading: string;
    readonly items: readonly PaletteCommand<undefined>[];
  }[] = [];

  if (links.length > 0) {
    sections.push({
      heading: "Shortlinks",
      items: links.map((item) => ({
        id: `golink:link:${item.short}`,
        label: `go/${item.short}`,
        detail: item.targetUrl,
        keywords: [
          item.short,
          describeLinkKind(item.kind),
          item.detail ?? "",
          item.shadows?.targetUrl ?? "",
        ]
          .filter((part) => part.length > 0)
          .join(" "),
        icon: sourceKindIcon(item.kind),
        href: `/${encodeURIComponent(item.short)}`,
      })),
    });
  }

  if (writesEnabled && onNewLink !== undefined) {
    sections.push({
      heading: "Actions",
      items: [
        {
          id: "golink:action:new",
          label: "New link",
          keywords: "create add shortlink",
          hint: "c",
          icon: ICONS.add,
          run: onNewLink,
        },
      ],
    });
  }

  sections.push({
    heading: "Filter sources",
    items: KIND_FILTER_OPTIONS.map((option) => ({
      id: `golink:filter:${option.value}`,
      label: `Show ${option.label}`,
      icon: option.icon,
      run: () => {
        onKindFilterChange(option.value);
      },
    })),
  });

  return sections;
}

/** The app frame: sidebar and phone drawer share the one declared nav. */
export function GolinkShell({
  theme,
  children,
  links = [],
  writesEnabled = false,
  onNewLink,
  onOpenShortcuts,
  ...nav
}: DirectoryNavProps & {
  readonly theme: ThemeStore;
  readonly children: ReactNode;
  readonly links?: readonly LinkItem[];
  readonly writesEnabled?: boolean;
  readonly onNewLink?: (() => void) | undefined;
  readonly onOpenShortcuts?: (() => void) | undefined;
}) {
  const railStatus = useHubRailStatus();
  const { onKindFilterChange } = nav;
  const localSections = useMemo<PaletteSections<undefined>>(
    () =>
      buildGolinkPaletteSections({
        links,
        writesEnabled,
        onKindFilterChange,
        onNewLink,
      }),
    [links, onKindFilterChange, onNewLink, writesEnabled],
  );
  return (
    <ToastProvider>
      <ConsoleCommandPalette
        store={paletteStore}
        currentAppId="golink"
        surfaces={PLATFORM_SURFACES}
        theme={theme}
        localSections={localSections}
        fetchSearch={hubFederatedSearch}
        {...(onOpenShortcuts === undefined ? {} : { onOpenShortcuts })}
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
    </ToastProvider>
  );
}
