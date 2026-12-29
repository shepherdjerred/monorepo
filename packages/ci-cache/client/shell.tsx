import { useMemo, type ReactNode, type RefObject } from "react";
import {
  BoxesIcon,
  CpuIcon,
  DatabaseIcon,
  GitPullRequestIcon,
  KeyboardIcon,
  LayersIcon,
  PackageCheckIcon,
  RefreshCwIcon,
  TerminalIcon,
} from "lucide-react";
import {
  Button,
  Chip,
  ConsoleCommandPalette,
  ConsoleShell,
  createCommandPaletteStore,
  HeaderBar,
  IconButton,
  Menu,
  MenuItem,
  MenuSeparator,
  RelativeTime,
  SearchField,
  SidebarGroup,
  SidebarItem,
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
  cliLogsCommand,
  cliMetricsCommand,
  cliSummaryCommand,
  cliTurboDryCommand,
  copyText,
} from "./helpers.ts";
import { buildCachePaletteSections, type NamespaceOption } from "./palette.ts";
import type {
  NamespaceCounts,
  NamespaceFilter,
  SummaryEntry,
} from "./types.ts";

export const SWITCHER_CURRENT = { label: "CI cache", mark: "cc" } as const;
const PALETTE_LABEL = "Search CI cache and platform";
const paletteStore = createCommandPaletteStore();
export const SWITCHER_APPS = CONSOLE_LINKS.map(({ label, url, group }) => ({
  label,
  url,
  group,
}));

export const NAMESPACE_OPTIONS: readonly NamespaceOption[] = [
  { value: "overview", label: "Overview", hint: "1", icon: LayersIcon },
  {
    value: "turbo-main",
    label: "Turbo (main)",
    hint: "2",
    icon: PackageCheckIcon,
  },
  {
    value: "turbo-pr",
    label: "Turbo (PR)",
    hint: "3",
    icon: GitPullRequestIcon,
  },
  { value: "gradle", label: "Gradle", hint: "4", icon: BoxesIcon },
  {
    value: "sccache-main",
    label: "sccache (main)",
    hint: "5",
    icon: CpuIcon,
  },
  { value: "sccache-pr", label: "sccache (PR)", hint: "6", icon: DatabaseIcon },
];

export function namespaceFilterLabel(filter: NamespaceFilter): string {
  return (
    NAMESPACE_OPTIONS.find((item) => item.value === filter)?.label ?? "Overview"
  );
}

export function CacheHeader({
  selected,
  generatedAt,
  isFetching = false,
  onRefresh,
  onOpenShortcuts,
}: {
  selected: NamespaceFilter;
  generatedAt?: number | undefined;
  isFetching?: boolean | undefined;
  onRefresh?: (() => void) | undefined;
  onOpenShortcuts?: (() => void) | undefined;
}): ReactNode {
  const scopeLabel = namespaceFilterLabel(selected);
  const metaText =
    selected === "overview" ? "Turbo · Gradle · sccache" : scopeLabel;

  return (
    <HeaderBar
      title="CI cache"
      meta={
        generatedAt === undefined ? (
          metaText
        ) : (
          <span className="ci-cache-inline">
            <span>{metaText}</span>
            <span>·</span>
            <span>
              Updated <RelativeTime value={generatedAt} />
            </span>
          </span>
        )
      }
      actions={
        <div className="ci-cache-header-actions">
          <Chip>Read-only</Chip>
          {onRefresh === undefined ? null : (
            <Button
              disabled={isFetching}
              onClick={onRefresh}
              aria-label="Refresh cache telemetry"
            >
              <RefreshCwIcon aria-hidden="true" />
              {isFetching ? "Refreshing…" : "Refresh"}
            </Button>
          )}
          {onOpenShortcuts === undefined ? null : (
            <IconButton
              icon={KeyboardIcon}
              label="Keyboard shortcuts (?)"
              onClick={onOpenShortcuts}
            />
          )}
        </div>
      }
    />
  );
}

/** Filters the namespace and blob tables; `/` focuses it. */
export function CacheFilterBar({
  query,
  selected,
  namespaceCount,
  entryCount,
  searchInputRef,
  onQueryChange,
  onResetFilters,
}: {
  query: string;
  selected: NamespaceFilter;
  namespaceCount?: number | undefined;
  entryCount?: number | undefined;
  searchInputRef: RefObject<HTMLInputElement | null>;
  onQueryChange: (next: string) => void;
  onResetFilters?: (() => void) | undefined;
}): ReactNode {
  const hasFilters = query.trim() !== "" || selected !== "overview";
  return (
    <div className="ci-cache-filter-row">
      <div className="ci-cache-filter-controls">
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
        {hasFilters && onResetFilters !== undefined ? (
          <Button onClick={onResetFilters}>Clear filters</Button>
        ) : null}
      </div>
      <div className="ci-cache-filter-meta">
        {namespaceCount !== undefined && entryCount !== undefined ? (
          <span className="ui-muted">
            {String(namespaceCount)} namespaces · {String(entryCount)} blobs
          </span>
        ) : null}
        <Menu
          label="Copy CLI inspection commands"
          align="end"
          trigger={
            <Button>
              <TerminalIcon aria-hidden="true" />
              Copy CLI
            </Button>
          }
        >
          <MenuItem
            icon={TerminalIcon}
            description="Fetch /api/summary via curl + jq"
            onSelect={() => {
              copyText(cliSummaryCommand(), "summary CLI command");
            }}
          >
            Copy summary jq command
          </MenuItem>
          <MenuItem
            icon={TerminalIcon}
            description="Inspect Prometheus cache gauges"
            onSelect={() => {
              copyText(cliMetricsCommand(), "metrics CLI command");
            }}
          >
            Copy metrics curl command
          </MenuItem>
          <MenuItem
            icon={TerminalIcon}
            description="Tail live ci-cache pod logs"
            onSelect={() => {
              copyText(cliLogsCommand(), "kubectl logs command");
            }}
          >
            Copy pod logs command
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            icon={PackageCheckIcon}
            description="Inspect brokered Turborepo cache via toolkit"
            onSelect={() => {
              copyText(cliTurboDryCommand(), "toolkit turbo command");
            }}
          >
            Copy toolkit turbo dry-run
          </MenuItem>
        </Menu>
      </div>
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
  entries = [],
  onInspectEntry,
  onRefresh,
  onToggleTab,
  onOpenShortcuts,
  children,
}: {
  counts: NamespaceCounts;
  selected: NamespaceFilter;
  theme: ThemeStore;
  onSelect: (next: NamespaceFilter) => void;
  entries?: readonly SummaryEntry[] | undefined;
  onInspectEntry?: ((entry: SummaryEntry) => void) | undefined;
  onRefresh?: (() => void) | undefined;
  onToggleTab?: (() => void) | undefined;
  onOpenShortcuts?: (() => void) | undefined;
  children: ReactNode;
}) {
  const railStatus = useHubRailStatus();
  const localSections = useMemo(
    () =>
      buildCachePaletteSections({
        namespaceOptions: NAMESPACE_OPTIONS,
        entries,
        onSelectNamespace: onSelect,
        onInspectEntry,
        onRefresh,
        onToggleTab,
      }),
    [entries, onInspectEntry, onRefresh, onSelect, onToggleTab],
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
        {...(onOpenShortcuts === undefined ? {} : { onOpenShortcuts })}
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
