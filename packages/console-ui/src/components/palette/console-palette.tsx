import { KeyboardIcon, SearchIcon, type LucideIcon } from "lucide-react";
import { useMemo } from "react";
import {
  CommandPalette,
  type CommandPaletteStore,
} from "@shepherdjerred/console-ui/components/command-palette.tsx";
import {
  CommandPaletteCommands,
  type PaletteCommand,
  type PaletteLoader,
  type PaletteSections,
} from "@shepherdjerred/console-ui/components/palette/palette-commands.tsx";
import {
  createRecentCommands,
  type RecentCommands,
} from "@shepherdjerred/console-ui/components/palette/recent-commands.ts";
import {
  DEFAULT_PLATFORM_SURFACES,
  type PlatformIconKey,
  type PlatformSurfaces,
} from "@shepherdjerred/console-ui/components/shell/platform-surfaces-data.ts";
import {
  hostDisplayName,
  resolvePlatformIcon,
} from "@shepherdjerred/console-ui/components/shell/platform-surfaces.ts";
import { buildCrossOriginHref } from "@shepherdjerred/console-ui/components/shell/return-context.tsx";
import { THEME_ICON } from "@shepherdjerred/console-ui/icons.ts";
import {
  nextThemePreference,
  type ThemeStore,
} from "@shepherdjerred/console-ui/theme.ts";

export type FederatedSearchResult = {
  readonly id: string;
  readonly category: string;
  readonly label: string;
  readonly detail?: string;
  readonly description?: string;
  readonly href: string;
  readonly icon?: PlatformIconKey;
};

export type FederatedSearchFetcher = (
  query: string,
  signal: AbortSignal,
) => Promise<readonly FederatedSearchResult[]>;

export type ConsoleCommandPaletteProps<Context = undefined> = {
  readonly store: CommandPaletteStore;
  /** Canonical id of the current console (e.g. `"hub"`, `"tracker"`, `"delivery"`). */
  readonly currentAppId: string;
  /** Platform surface inventory; defaults to `DEFAULT_PLATFORM_SURFACES`. */
  readonly surfaces?: PlatformSurfaces;
  /** Theme store; adds a quick theme-switch command when provided. */
  readonly theme?: ThemeStore;
  /** App-local sections (pages, actions, multi-step commands). */
  readonly localSections?: PaletteSections<Context | undefined>;
  /** Context passed to `localSections` command `run()` callbacks. */
  readonly context?: Context;
  /** Optional live federated search loader (180ms debounce, abortable). */
  readonly fetchSearch?: FederatedSearchFetcher;
  /** Opens the app's `ShortcutSheet` (`?`) when provided. */
  readonly onOpenShortcuts?: () => void;
  /**
   * Custom same-tab navigation handler; defaults to `location.assign(href)`
   * (⌘/Ctrl-click always opens in a new tab via the native `<a>` href).
   */
  readonly onNavigate?: (href: string) => void;
  readonly label?: string;
  readonly placeholder?: string;
  readonly recent?: RecentCommands;
  readonly recentStorageKey?: string;
  readonly debounceMs?: number;
  readonly minQueryLength?: number;
};

function defaultNavigate(href: string): void {
  if ("location" in globalThis) globalThis.location.assign(href);
}

function currentReturnPath(): string | undefined {
  if (!("location" in globalThis)) return undefined;
  const path = `${globalThis.location.pathname}${globalThis.location.search}`;
  return path.startsWith("/") && !path.startsWith("//") ? path : "/";
}

function groupFederatedResults<Context>(
  results: readonly FederatedSearchResult[],
  navigate: (href: string) => void,
): PaletteSections<Context> {
  const groups = new Map<string, PaletteCommand<Context>[]>();
  for (const result of results) {
    const icon: LucideIcon =
      result.icon === undefined ? SearchIcon : resolvePlatformIcon(result.icon);
    const command: PaletteCommand<Context> = {
      id: `federated:${result.category}:${result.id}`,
      label: result.label,
      ...(result.detail === undefined ? {} : { detail: result.detail }),
      ...(result.description === undefined
        ? {}
        : { description: result.description }),
      icon,
      href: result.href,
      run: () => {
        navigate(result.href);
      },
    };
    const bucket = groups.get(result.category) ?? [];
    bucket.push(command);
    groups.set(result.category, bucket);
  }
  return [...groups.entries()].map(([heading, items]) => ({ heading, items }));
}

/**
 * Standardized cross-console ⌘K palette wrapping `CommandPalette`,
 * `CommandPaletteCommands`, and `createRecentCommands`:
 * 1. Recent commands
 * 2. App-local pages & actions
 * 3. Switch Console / Hub Module (same-tab default, ⌘-click new tab)
 * 4. Live Federated Search (180ms debounce, abortable, degrades cleanly)
 * 5. Theme toggle & Keyboard shortcuts (`?`).
 */
export function ConsoleCommandPalette<Context = undefined>({
  store,
  currentAppId,
  surfaces = DEFAULT_PLATFORM_SURFACES,
  theme,
  localSections = [],
  context,
  fetchSearch,
  onOpenShortcuts,
  onNavigate = defaultNavigate,
  label = "Search platform and commands",
  placeholder = "Search consoles, records, or commands…",
  recent,
  recentStorageKey,
  debounceMs = 180,
  minQueryLength = 1,
}: ConsoleCommandPaletteProps<Context>): React.JSX.Element {
  const preference = theme?.useThemePreference();
  const recentStore = useMemo(
    () =>
      recent ??
      createRecentCommands({
        key: recentStorageKey ?? `ops-palette-recent:${currentAppId}`,
      }),
    [currentAppId, recent, recentStorageKey],
  );

  const sections = useMemo<PaletteSections<Context | undefined>>(() => {
    const hubHost =
      surfaces.operatorConsoles.find((entry) => entry.id === "hub")?.host ??
      "https://hub.tailnet-1a49.ts.net";
    const returnTo = currentReturnPath();

    const consoleItems: PaletteCommand<Context | undefined>[] =
      surfaces.operatorConsoles.map((entry) => {
        const href =
          entry.id === currentAppId
            ? entry.host
            : buildCrossOriginHref({
                targetHost: entry.host,
                fromAppId: currentAppId,
                ...(returnTo === undefined ? {} : { returnTo }),
              });
        return {
          id: `console:${entry.id}`,
          label: entry.label,
          detail: hostDisplayName(entry.host),
          keywords: `${entry.id} ${entry.mark} ${entry.serviceId} console`,
          icon: resolvePlatformIcon(entry.icon),
          href,
          checked: entry.id === currentAppId,
          run: () => {
            onNavigate(href);
          },
        };
      });

    const hubModuleItems: PaletteCommand<Context | undefined>[] =
      surfaces.hubModules
        .filter((module) => module.id !== "core")
        .map((module) => {
          const href =
            currentAppId === "hub"
              ? module.path
              : buildCrossOriginHref({
                  targetHost: hubHost,
                  path: module.path,
                  fromAppId: currentAppId,
                  ...(returnTo === undefined ? {} : { returnTo }),
                });
          return {
            id: `hub-module:${module.id}`,
            label: `Hub · ${module.label}`,
            detail: module.path,
            keywords: `hub module ${module.id} ${module.label}`,
            icon: resolvePlatformIcon(module.icon),
            href,
            run: () => {
              onNavigate(href);
            },
          };
        });

    const utilityItems: PaletteCommand<Context | undefined>[] = [];
    if (theme !== undefined && preference !== undefined) {
      const next = nextThemePreference(preference);
      utilityItems.push({
        id: "platform:theme-toggle",
        label: `Switch theme to ${next}`,
        detail: `Current: ${preference}`,
        keywords: "theme dark light system appearance color scheme",
        icon: THEME_ICON[next],
        stay: true,
        run: () => {
          theme.setThemePreference(next);
        },
      });
    }
    if (onOpenShortcuts !== undefined) {
      utilityItems.push({
        id: "platform:shortcuts",
        label: "Keyboard shortcuts",
        hint: "?",
        keywords: "keys hotkeys help reference",
        icon: KeyboardIcon,
        run: () => {
          onOpenShortcuts();
        },
      });
    }

    return [
      ...localSections,
      { heading: "Switch console", items: consoleItems },
      { heading: "Hub modules", items: hubModuleItems },
      ...(utilityItems.length === 0
        ? []
        : [{ heading: "Preferences", items: utilityItems }]),
    ];
  }, [
    currentAppId,
    localSections,
    onNavigate,
    onOpenShortcuts,
    preference,
    surfaces,
    theme,
  ]);

  const loadSections = useMemo<PaletteLoader<
    Context | undefined
  > | null>(() => {
    if (fetchSearch === undefined) return null;
    return async (query, signal) => {
      const results = await fetchSearch(query, signal);
      return groupFederatedResults<Context | undefined>(results, onNavigate);
    };
  }, [fetchSearch, onNavigate]);

  return (
    <CommandPalette store={store} label={label}>
      <CommandPaletteCommands<Context | undefined>
        store={store}
        label={label}
        placeholder={placeholder}
        context={context}
        sections={sections}
        {...(loadSections === null ? {} : { loadSections })}
        debounceMs={debounceMs}
        minQueryLength={minQueryLength}
        searchingText="Searching Hub…"
        errorText="Hub search unavailable"
        recent={recentStore}
      />
    </CommandPalette>
  );
}
