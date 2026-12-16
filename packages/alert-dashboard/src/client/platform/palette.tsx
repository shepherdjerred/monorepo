import { fetchHubFederatedSearch } from "@shepherdjerred/console-client";
import {
  ConsoleCommandPalette,
  ShortcutSheet,
  createCommandPaletteStore,
  createShortcutRegistry,
  type FederatedSearchResult,
  type PaletteCommand,
  type PaletteSections,
} from "@shepherdjerred/console-ui";
import {
  APP_HOSTS,
  PLATFORM_SURFACES,
} from "@shepherdjerred/ops-model/tool-links.ts";
import { useNavigate } from "@tanstack/react-router";
import { TerminalIcon } from "lucide-react";
import { useCallback, useMemo, useSyncExternalStore } from "react";

import { themeStore } from "#client/theme.ts";
import { openQuickCreateIssue } from "#modules/tracker/store.ts";
import type { ModuleCommandContext } from "./module.ts";
import { useRegistry } from "./registry.tsx";

const PALETTE_LABEL = "Search platform and commands";

/** Whether the palette is open; creating it binds ⌘K and Ctrl+K. */
export const paletteStore = createCommandPaletteStore();

let shortcutsOpenState = false;
const shortcutListeners = new Set<() => void>();

function setShortcutsOpen(next: boolean | ((prev: boolean) => boolean)): void {
  const value = typeof next === "function" ? next(shortcutsOpenState) : next;
  if (value === shortcutsOpenState) return;
  shortcutsOpenState = value;
  for (const listener of shortcutListeners) listener();
}

function subscribeShortcutsOpen(listener: () => void): () => void {
  shortcutListeners.add(listener);
  return () => {
    shortcutListeners.delete(listener);
  };
}

function getShortcutsOpen(): boolean {
  return shortcutsOpenState;
}

const hubShortcutRegistry = createShortcutRegistry();
hubShortcutRegistry.register([
  {
    id: "hub-palette",
    keys: "Mod+K",
    description: "Open federated command palette",
    group: "Global",
  },
  {
    id: "hub-sidebar",
    keys: "[",
    description: "Toggle app sidebar",
    group: "Global",
  },
  {
    id: "hub-create-issue",
    keys: "c",
    description: "Create Tracker issue",
    group: "Global",
    run: () => {
      openQuickCreateIssue({});
    },
  },
  {
    id: "hub-shortcuts-help",
    keys: "?",
    description: "Show keyboard shortcuts",
    group: "Global",
    run: () => {
      setShortcutsOpen((prev) => !prev);
    },
  },
]);

function isSameOriginHubUrl(href: string): string | null {
  if (href.startsWith("/") && !href.startsWith("//")) return href;
  try {
    const target = new URL(href);
    const hubHost = new URL(APP_HOSTS.hub).origin;
    const currentOrigin =
      "location" in globalThis ? globalThis.location.origin : hubHost;
    if (target.origin === currentOrigin || target.origin === hubHost) {
      return `${target.pathname}${target.search}${target.hash}`;
    }
  } catch {
    // Non-URL falls through.
  }
  return null;
}

/**
 * Hub's Option A command palette wrapping `ConsoleCommandPalette`:
 * - Recent commands
 * - Hub pages & module commands (including "Create Tracker issue")
 * - Switch console / Hub module (from `PLATFORM_SURFACES`)
 * - Live federated search (`GET /api/v1/search?q=...`) across Services,
 *   Tracker, Forum, Incidents, Security, Traces, Alerts, Errors, Deployments,
 *   Agents, and Experiments
 * - Theme switcher & Keyboard shortcuts (`?`).
 */
export function CommandPalette(): React.JSX.Element {
  const registry = useRegistry();
  const navigate = useNavigate();
  const shortcutsOpen = useSyncExternalStore(
    subscribeShortcutsOpen,
    getShortcutsOpen,
    () => false,
  );

  const onNavigate = useCallback(
    (href: string) => {
      const localPath = isSameOriginHubUrl(href);
      if (localPath !== null) {
        void navigate({ href: localPath });
        return;
      }
      if ("location" in globalThis) {
        globalThis.location.assign(href);
      }
    },
    [navigate],
  );

  const commandContext = useMemo<ModuleCommandContext>(
    () => ({
      navigate: (to) => {
        void navigate({ href: to });
      },
    }),
    [navigate],
  );

  const localSections = useMemo<
    PaletteSections<ModuleCommandContext | undefined>
  >(() => {
    const pages: PaletteCommand<ModuleCommandContext | undefined>[] =
      registry.nav.map((item) => ({
        id: `page:${item.to}`,
        label: `Go to ${item.title}`,
        detail: item.group,
        keywords: [
          item.label,
          item.group,
          item.title,
          ...(item.keywords ?? []),
        ].join(" "),
        icon: item.icon,
        href: item.to,
        run: () => {
          void navigate({ href: item.to });
        },
      }));

    const commands: PaletteCommand<ModuleCommandContext | undefined>[] =
      registry.modules.flatMap((module) =>
        (module.commands ?? []).map((command) => ({
          id: `command:${module.id}:${command.id}`,
          label: command.label,
          keywords: (command.keywords ?? []).join(" "),
          icon: command.icon ?? TerminalIcon,
          run: () => command.run(commandContext),
        })),
      );

    return [
      ...(pages.length === 0 ? [] : [{ heading: "Hub pages", items: pages }]),
      ...(commands.length === 0
        ? []
        : [{ heading: "Hub commands", items: commands }]),
    ];
  }, [commandContext, navigate, registry]);

  const fetchSearch = useCallback(
    async (
      query: string,
      signal: AbortSignal,
    ): Promise<readonly FederatedSearchResult[]> => {
      const hubOrigin =
        "location" in globalThis ? globalThis.location.origin : APP_HOSTS.hub;
      const response = await fetchHubFederatedSearch(query, {
        hubOrigin,
        signal,
      });
      return response.results.map((item): FederatedSearchResult => ({
        id: item.id,
        category: item.category,
        label: item.label,
        href: item.href,
        ...(item.detail === undefined ? {} : { detail: item.detail }),
        ...(item.description === undefined
          ? {}
          : { description: item.description }),
        ...(item.icon === undefined ? {} : { icon: item.icon }),
      }));
    },
    [],
  );

  return (
    <>
      <ConsoleCommandPalette<ModuleCommandContext>
        store={paletteStore}
        currentAppId="hub"
        surfaces={PLATFORM_SURFACES}
        theme={themeStore}
        localSections={localSections}
        context={commandContext}
        fetchSearch={fetchSearch}
        onNavigate={onNavigate}
        onOpenShortcuts={() => {
          setShortcutsOpen(true);
        }}
        label={PALETTE_LABEL}
        placeholder="Search consoles, services, Tracker, Errors, Deployments, or commands…"
      />
      <ShortcutSheet
        registry={hubShortcutRegistry}
        open={shortcutsOpen}
        onOpenChange={setShortcutsOpen}
      />
    </>
  );
}
