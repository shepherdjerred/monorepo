import type { HubFederatedSearchItem } from "@shepherdjerred/console-client";
import {
  ConsoleCommandPalette,
  ShortcutSheet,
  createCommandPaletteStore,
  createShortcutRegistry,
  type FederatedSearchResult,
  type PaletteCommand,
  type PaletteSections,
} from "@shepherdjerred/console-ui";
import { useHiddenConsoles } from "@shepherdjerred/console-ui/components/shell/hidden-consoles.ts";
import {
  APP_HOSTS,
  PLATFORM_SURFACES,
} from "@shepherdjerred/ops-model/tool-links.ts";
import { useNavigate } from "@tanstack/react-router";
import { TerminalIcon } from "lucide-react";
import { useCallback, useMemo, useSyncExternalStore } from "react";

import { trpcClient } from "#client/trpc.ts";
import { openQuickCreateIssue } from "#modules/tracker/store.ts";
import type {
  ModuleCommandContext,
  ModuleRegistry,
  ModuleSearchResult,
} from "./module.ts";
import { searchableModules } from "./palette-items.ts";
import { useRegistry } from "./registry.tsx";

const PALETTE_LABEL = "Search and commands";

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

function isHubShortcutBlocked(): boolean {
  if (
    "location" in globalThis &&
    globalThis.location.pathname.startsWith("/kit")
  ) {
    return true;
  }
  if (typeof document === "undefined") return false;
  return (
    document.querySelector(
      '[role="dialog"], [role="alertdialog"], dialog[open]',
    ) !== null
  );
}

const hubShortcutRegistry = createShortcutRegistry({
  isBlocked: isHubShortcutBlocked,
});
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

function normalizeHubTarget(href: string): string {
  return isSameOriginHubUrl(href) ?? href;
}

type ModuleSearchBatch = {
  readonly moduleId: string;
  readonly results: readonly ModuleSearchResult[];
};

function appendModuleResults(
  settlements: readonly PromiseSettledResult<ModuleSearchBatch>[],
  seen: Set<string>,
  target: FederatedSearchResult[],
): void {
  for (const settlement of settlements) {
    if (settlement.status !== "fulfilled") continue;
    const { moduleId, results } = settlement.value;
    for (const item of results) {
      const dedupeKey = `${item.group}:${normalizeHubTarget(item.to)}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      target.push({
        id: `module:${moduleId}:${item.id}`,
        category: item.group,
        label: item.label,
        href: item.to,
        ...(item.detail === undefined ? {} : { detail: item.detail }),
      });
    }
  }
}

function appendFederatedResults(
  results: readonly HubFederatedSearchItem[],
  seen: Set<string>,
  target: FederatedSearchResult[],
): void {
  for (const item of results) {
    const dedupeKey = `${item.category}:${normalizeHubTarget(item.href)}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    target.push({
      id: item.id,
      category: item.category,
      label: item.label,
      href: item.href,
      ...(item.detail === undefined ? {} : { detail: item.detail }),
      ...(item.description === undefined
        ? {}
        : { description: item.description }),
      ...(item.icon === undefined ? {} : { icon: item.icon }),
    });
  }
}

async function runCombinedHubSearch(
  registry: ModuleRegistry,
  query: string,
  signal: AbortSignal,
): Promise<readonly FederatedSearchResult[]> {
  const searchers = searchableModules(registry);

  const [moduleSettlements, federatedSettlement] = await Promise.all([
    Promise.allSettled(
      searchers.map(async (module) => ({
        moduleId: module.id,
        results: await module.search(query, signal),
      })),
    ),
    trpcClient.search.query.query({ q: query }, { signal }).then(
      (value) => ({ status: "fulfilled" as const, value }),
      (error: unknown) => ({ status: "rejected" as const, error }),
    ),
  ]);

  const merged: FederatedSearchResult[] = [];
  const seen = new Set<string>();
  appendModuleResults(moduleSettlements, seen, merged);

  if (federatedSettlement.status === "fulfilled") {
    appendFederatedResults(federatedSettlement.value.results, seen, merged);
  } else if (merged.length === 0) {
    throw federatedSettlement.error;
  }

  return merged;
}

/**
 * Hub's Option A command palette wrapping `ConsoleCommandPalette`:
 * - Recent commands
 * - Hub pages & module commands (including "Create Tracker issue")
 * - Switch console / Hub module (from `PLATFORM_SURFACES`)
 * - Live federated search (`GET /api/v1/search?q=...`) merged with local Hub
 *   module searchers (Services, Alerts, Packages, Renovate, Golinks, Traces,
 *   Agents, Tracker, Forum, Incidents, Security, Errors, Deployments,
 *   Experiments)
 * - Keyboard shortcuts (`?`).
 */
export function CommandPalette(): React.JSX.Element {
  const registry = useRegistry();
  const navigate = useNavigate();
  const hidden = useHiddenConsoles();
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
        (module.commands ?? [])
          .filter(
            ({ consoleId }) =>
              consoleId === undefined || !hidden.includes(consoleId),
          )
          .map((command) => ({
            id: `command:${module.id}:${command.id}`,
            label: command.label,
            keywords: (command.keywords ?? []).join(" "),
            icon: command.icon ?? TerminalIcon,
            run: () => command.run(commandContext),
          })),
      );

    return [
      ...(pages.length === 0 ? [] : [{ heading: "Pages", items: pages }]),
      ...(commands.length === 0
        ? []
        : [{ heading: "Commands", items: commands }]),
    ];
  }, [commandContext, hidden, navigate, registry]);

  const fetchSearch = useCallback(
    (query: string, signal: AbortSignal) =>
      runCombinedHubSearch(registry, query, signal),
    [registry],
  );

  return (
    <>
      <ConsoleCommandPalette<ModuleCommandContext>
        store={paletteStore}
        currentAppId="hub"
        surfaces={PLATFORM_SURFACES}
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
