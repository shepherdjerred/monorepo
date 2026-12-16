import { useMemo, type ReactNode, type RefObject } from "react";
import {
  BoxesIcon,
  CpuIcon,
  DatabaseIcon,
  GitPullRequestIcon,
  LayersIcon,
  PackageCheckIcon,
  type LucideIcon,
} from "lucide-react";
import {
  Chip,
  ConsoleCommandPalette,
  ConsoleShell,
  createCommandPaletteStore,
  HeaderBar,
  SearchField,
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
import type { NamespaceCounts, NamespaceFilter } from "./types.ts";

export const SWITCHER_CURRENT = { label: "CI cache", mark: "cc" } as const;
const PALETTE_LABEL = "Search CI cache and platform";
const paletteStore = createCommandPaletteStore();
export const SWITCHER_APPS = CONSOLE_LINKS.map(({ label, url, group }) => ({
  label,
  url,
  group,
}));

export const NAMESPACE_OPTIONS: readonly {
  readonly value: NamespaceFilter;
  readonly label: string;
  readonly icon: LucideIcon;
}[] = [
  { value: "overview", label: "Overview", icon: LayersIcon },
  { value: "turbo-main", label: "Turbo (main)", icon: PackageCheckIcon },
  { value: "turbo-pr", label: "Turbo (PR)", icon: GitPullRequestIcon },
  { value: "gradle", label: "Gradle", icon: BoxesIcon },
  { value: "sccache-main", label: "sccache (main)", icon: CpuIcon },
  { value: "sccache-pr", label: "sccache (PR)", icon: DatabaseIcon },
];

export function namespaceFilterLabel(filter: NamespaceFilter): string {
  return (
    NAMESPACE_OPTIONS.find((item) => item.value === filter)?.label ?? "Overview"
  );
}

export function CacheHeader({
  selected,
}: {
  selected: NamespaceFilter;
}): ReactNode {
  const scopeLabel = namespaceFilterLabel(selected);
  return (
    <HeaderBar
      title="CI cache"
      meta={selected === "overview" ? "Turbo · Gradle · sccache" : scopeLabel}
      actions={<Chip>Read-only</Chip>}
    />
  );
}

/** Filters the namespace and blob tables; `/` focuses it. */
export function CacheFilterBar({
  query,
  searchInputRef,
  onQueryChange,
}: {
  query: string;
  searchInputRef: RefObject<HTMLInputElement | null>;
  onQueryChange: (next: string) => void;
}): ReactNode {
  return (
    <div className="ui-toolbar">
      <SearchField
        ref={searchInputRef}
        label="Filter cache namespaces and keys"
        name="q"
        value={query}
        placeholder="Key, hash or namespace (/)"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        enterKeyHint="search"
        onChange={(event) => {
          onQueryChange(event.target.value);
        }}
      />
    </div>
  );
}

function NamespaceButton({
  className,
  "aria-current": ariaCurrent,
  children,
  onSelect,
}: SidebarLinkProps & { onSelect: () => void }) {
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

function NamespaceNav({
  counts,
  selected,
  onSelect,
  close,
}: {
  readonly counts: NamespaceCounts;
  readonly selected: NamespaceFilter;
  readonly onSelect: (next: NamespaceFilter) => void;
  readonly close?: (() => void) | undefined;
}) {
  return (
    <SidebarGroup label="Namespaces">
      {NAMESPACE_OPTIONS.map((option) => (
        <SidebarItem
          key={option.value}
          href={option.value === "overview" ? "/" : `/?ns=${option.value}`}
          label={option.label}
          icon={option.icon}
          count={counts[option.value]}
          current={selected === option.value}
          renderLink={(props) => (
            <NamespaceButton
              {...props}
              onSelect={() => {
                onSelect(option.value);
                close?.();
              }}
            />
          )}
        />
      ))}
    </SidebarGroup>
  );
}

function makeNamespaceNav(
  counts: NamespaceCounts,
  selected: NamespaceFilter,
  onSelect: (next: NamespaceFilter) => void,
): (close?: () => void) => ReactNode {
  return (close) => (
    <NamespaceNav
      counts={counts}
      selected={selected}
      onSelect={onSelect}
      close={close}
    />
  );
}

/** The app frame: sidebar on desktop, top bar and drawer on a phone. */
export function CacheShell({
  counts,
  selected,
  theme,
  onSelect,
  children,
}: {
  counts: NamespaceCounts;
  selected: NamespaceFilter;
  theme: ThemeStore;
  onSelect: (next: NamespaceFilter) => void;
  children: ReactNode;
}) {
  const railStatus = useHubRailStatus();
  const localSections = useMemo<PaletteSections<undefined>>(
    () => [
      {
        heading: "Namespaces",
        items: NAMESPACE_OPTIONS.map((option) => ({
          id: `ci-cache:ns:${option.value}`,
          label: option.label,
          icon: option.icon,
          run: () => {
            onSelect(option.value);
          },
        })),
      },
    ],
    [onSelect],
  );
  return (
    <>
      <ConsoleCommandPalette
        store={paletteStore}
        currentAppId="ci-cache"
        surfaces={PLATFORM_SURFACES}
        theme={theme}
        localSections={localSections}
        fetchSearch={hubFederatedSearch}
        label={PALETTE_LABEL}
      />
      <ConsoleShell
        app={SWITCHER_CURRENT}
        currentAppId="ci-cache"
        apps={SWITCHER_APPS}
        surfaces={PLATFORM_SURFACES}
        {...(railStatus === undefined ? {} : { railStatus })}
        navLabel="CI cache namespaces"
        theme={theme}
        palette={{ store: paletteStore, label: PALETTE_LABEL }}
        nav={makeNamespaceNav(counts, selected, onSelect)}
      >
        {children}
      </ConsoleShell>
    </>
  );
}
