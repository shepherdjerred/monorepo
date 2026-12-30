import { useMemo } from "react";
import {
  FileCode2Icon,
  GlobeIcon,
  KeyboardIcon,
  LayersIcon,
  PackageCheckIcon,
  PackageIcon,
  RefreshCwIcon,
  TerminalIcon,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import {
  Button,
  Chip,
  ConsoleCommandPalette,
  ConsoleShell,
  HeaderBar,
  IconButton,
  ShortcutSheet,
  SidebarGroup,
  SidebarItem,
  ToastProvider,
  createCommandPaletteStore,
  toast,
  type PaletteSections,
  type ShortcutRegistry,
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
  buildHelmRepoAddCommand,
  type CatalogCounts,
  type CatalogFilter,
  type ChartSummaryItem,
} from "./model.ts";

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
  isFetching = false,
  onRefresh,
  onOpenShortcuts,
}: {
  readonly catalogRevision: number | null;
  readonly isFetching?: boolean;
  readonly onRefresh?: (() => void) | undefined;
  readonly onOpenShortcuts?: (() => void) | undefined;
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
          {onRefresh === undefined ? null : (
            <IconButton
              icon={RefreshCwIcon}
              label="Refresh catalog (r)"
              disabled={isFetching}
              onClick={onRefresh}
            />
          )}
          {onOpenShortcuts === undefined ? null : (
            <IconButton
              icon={KeyboardIcon}
              label="Keyboard shortcuts (?)"
              onClick={onOpenShortcuts}
            />
          )}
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

async function copyHelmRepoAdd(): Promise<void> {
  try {
    await navigator.clipboard.writeText(buildHelmRepoAddCommand());
    toast.notify("Copied helm repo add command");
  } catch {
    toast.error("Copy failed");
  }
}

/** The app frame: sidebar on desktop, top bar and drawer on a phone. */
export function ChartsShell({
  counts,
  filter,
  charts,
  theme,
  shortcutRegistry,
  shortcutsOpen = false,
  onShortcutsOpenChange,
  onFilterChange,
  onInspectChart,
  children,
}: {
  readonly counts: CatalogCounts;
  readonly filter: CatalogFilter;
  readonly charts?: readonly ChartSummaryItem[];
  readonly theme: ThemeStore;
  readonly shortcutRegistry?: ShortcutRegistry | undefined;
  readonly shortcutsOpen?: boolean;
  readonly onShortcutsOpenChange?: ((open: boolean) => void) | undefined;
  readonly onFilterChange: (next: CatalogFilter) => void;
  readonly onInspectChart?: ((name: string) => void) | undefined;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const railStatus = useHubRailStatus();
  const localSections = useMemo<PaletteSections<undefined>>(() => {
    const sections: {
      readonly heading: string;
      readonly items: PaletteSections<undefined>[number]["items"];
    }[] = [];

    if (
      onInspectChart !== undefined &&
      charts !== undefined &&
      charts.length > 0
    ) {
      sections.push({
        heading: "Charts",
        items: charts.map((chart) => ({
          id: `charts:chart:${chart.name}`,
          label: chart.name,
          detail: chart.latestVersion,
          ...(chart.description === ""
            ? {}
            : { description: chart.description }),
          keywords: [
            chart.kind,
            chart.latestAppVersion,
            ...chart.releases.map((r) => r.version),
          ]
            .filter((part) => part !== "")
            .join(" "),
          icon: chart.kind === "first-party" ? PackageIcon : GlobeIcon,
          run: () => {
            onInspectChart(chart.name);
          },
        })),
      });
    }

    sections.push(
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
            id: "charts:copy-repo-add",
            label: "Copy helm repo add command",
            detail: "helm repo add homelab …",
            icon: TerminalIcon,
            run: () => {
              void copyHelmRepoAdd();
            },
          },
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
    );

    return sections;
  }, [charts, onFilterChange, onInspectChart]);

  return (
    <ToastProvider>
      <ConsoleCommandPalette
        store={paletteStore}
        currentAppId="charts"
        surfaces={PLATFORM_SURFACES}
        theme={theme}
        localSections={localSections}
        fetchSearch={hubFederatedSearch}
        label={PALETTE_LABEL}
      />
      {shortcutRegistry === undefined ||
      onShortcutsOpenChange === undefined ? null : (
        <ShortcutSheet
          registry={shortcutRegistry}
          open={shortcutsOpen}
          onOpenChange={onShortcutsOpenChange}
        />
      )}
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
    </ToastProvider>
  );
}
