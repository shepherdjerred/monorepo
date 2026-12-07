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
  ConsoleShell,
  HeaderBar,
  SidebarGroup,
  SidebarItem,
  type SidebarLinkProps,
  type ThemeStore,
} from "@shepherdjerred/console-ui";
import { CONSOLE_LINKS } from "@shepherdjerred/ops-model/tool-links.ts";
import type { CatalogCounts, CatalogFilter } from "./model.ts";

const SWITCHER_CURRENT = { label: "Charts", mark: "ch" } as const;
export const SWITCHER_APPS = CONSOLE_LINKS.filter(
  ({ id }) => id !== "charts",
).map(({ label, url, group }) => ({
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
  return (
    <ConsoleShell
      app={SWITCHER_CURRENT}
      apps={SWITCHER_APPS}
      navLabel="Charts catalog"
      theme={theme}
      nav={createChartsNav({ counts, filter, onFilterChange })}
    >
      {children}
    </ConsoleShell>
  );
}
