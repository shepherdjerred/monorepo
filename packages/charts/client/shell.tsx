import { useMemo } from "react";
import {
  FileCode2Icon,
  GlobeIcon,
  LayersIcon,
  PackageCheckIcon,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import {
  Button,
  Chip,
  ConsoleCommandPalette,
  ConsoleShell,
  createCommandPaletteStore,
  HeaderBar,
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
import type { CatalogCounts, CatalogFilter } from "./model.ts";

const SWITCHER_CURRENT = { label: "Charts", mark: "ch" } as const;
const PALETTE_LABEL = "Search Charts and platform";
const paletteStore = createCommandPaletteStore();
export const SWITCHER_APPS = CONSOLE_LINKS.map(({ label, url, group }) => ({
  label,
  url,
  group,
}));

export const CATALOG_FILTER_OPTIONS: readonly {
  readonly value: CatalogFilter;
  readonly label: string;
  readonly icon: LucideIcon;
}[] = [
  { value: "all", label: "All", icon: LayersIcon },
  { value: "first-party", label: "First-party", icon: PackageCheckIcon },
  { value: "upstream", label: "Upstream mirrors", icon: GlobeIcon },
];

export function ChartsHeader({
  catalogRevision,
}: {
  readonly catalogRevision: number | null;
}): React.JSX.Element {
  return (
    <HeaderBar
      title="Charts"
      {...(catalogRevision === null
        ? {}
        : { meta: `Revision ${String(catalogRevision)}` })}
      actions={
        <>
          <Chip>Read-only</Chip>
          <Button nativeButton={false} render={<a href="/index.yaml" />}>
            <FileCode2Icon aria-hidden="true" />
            index.yaml
          </Button>
        </>
      }
    />
  );
}

function FilterButton({
  className,
  "aria-current": ariaCurrent,
  children,
  onSelect,
}: SidebarLinkProps & { readonly onSelect: () => void }): React.JSX.Element {
  return (
    <button
      type="button"
      className={className}
      aria-current={ariaCurrent}
      onClick={onSelect}
    >
      {children}
    </button>
  );
}

type ChartsNavProps = {
  readonly counts: CatalogCounts;
  readonly filter: CatalogFilter;
  readonly onFilterChange: (next: CatalogFilter) => void;
  readonly onClose: (() => void) | undefined;
};

function ChartsNav({
  counts,
  filter,
  onFilterChange,
  onClose,
}: ChartsNavProps): React.JSX.Element {
  return (
    <>
      <SidebarGroup label="Catalog">
        {CATALOG_FILTER_OPTIONS.map((option) => (
          <SidebarItem
            key={option.value}
            href={option.value === "all" ? "/" : `/?kind=${option.value}`}
            label={option.label}
            icon={option.icon}
            count={counts[option.value]}
            current={filter === option.value}
            renderLink={(props) => (
              <FilterButton
                {...props}
                onSelect={() => {
                  onFilterChange(option.value);
                  onClose?.();
                }}
              />
            )}
          />
        ))}
      </SidebarGroup>
      <SidebarGroup label="Repository">
        <SidebarItem
          href="/index.yaml"
          label="Helm index.yaml"
          icon={FileCode2Icon}
        />
      </SidebarGroup>
    </>
  );
}

function createChartsNav(
  props: Omit<ChartsNavProps, "onClose">,
): (close?: () => void) => React.JSX.Element {
  return (close) => <ChartsNav {...props} onClose={close} />;
}

/** The app frame: sidebar on desktop, top bar and drawer on a phone. */
export function ChartsShell({
  counts,
  filter,
  theme,
  onFilterChange,
  children,
}: {
  readonly counts: CatalogCounts;
  readonly filter: CatalogFilter;
  readonly theme: ThemeStore;
  readonly onFilterChange: (next: CatalogFilter) => void;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const railStatus = useHubRailStatus();
  const localSections = useMemo<PaletteSections<undefined>>(
    () => [
      {
        heading: "Catalog filters",
        items: CATALOG_FILTER_OPTIONS.map((option) => ({
          id: `charts:filter:${option.value}`,
          label: `Show ${option.label}`,
          icon: option.icon,
          run: () => {
            onFilterChange(option.value);
          },
        })),
      },
      {
        heading: "Repository",
        items: [
          {
            id: "charts:index-yaml",
            label: "Open Helm index.yaml",
            detail: "/index.yaml",
            icon: FileCode2Icon,
            href: "/index.yaml",
            run: () => {
              if ("location" in globalThis) {
                globalThis.location.assign("/index.yaml");
              }
            },
          },
        ],
      },
    ],
    [onFilterChange],
  );
  return (
    <>
      <ConsoleCommandPalette
        store={paletteStore}
        currentAppId="charts"
        surfaces={PLATFORM_SURFACES}
        theme={theme}
        localSections={localSections}
        fetchSearch={hubFederatedSearch}
        label={PALETTE_LABEL}
      />
      <ConsoleShell
        app={SWITCHER_CURRENT}
        currentAppId="charts"
        apps={SWITCHER_APPS}
        surfaces={PLATFORM_SURFACES}
        {...(railStatus === undefined ? {} : { railStatus })}
        navLabel="Charts catalog"
        theme={theme}
        palette={{ store: paletteStore, label: PALETTE_LABEL }}
        nav={createChartsNav({ counts, filter, onFilterChange })}
      >
        {children}
      </ConsoleShell>
    </>
  );
}
