import { useCallback, useMemo, type RefCallback, type RefObject } from "react";
import {
  createShortcutRegistry,
  type ShortcutRegistry,
} from "@shepherdjerred/console-ui";
import type { NamespaceFilter } from "./types.ts";

const SCOPE_SHORTCUTS: readonly {
  readonly key: string;
  readonly scope: NamespaceFilter;
  readonly label: string;
}[] = [
  { key: "1", scope: "overview", label: "Overview" },
  { key: "2", scope: "turbo-main", label: "Turbo (main)" },
  { key: "3", scope: "turbo-pr", label: "Turbo (PR)" },
  { key: "4", scope: "gradle", label: "Gradle" },
  { key: "5", scope: "sccache-main", label: "sccache (main)" },
  { key: "6", scope: "sccache-pr", label: "sccache (PR)" },
];

export type CacheShortcutActions = {
  readonly blocked: boolean;
  readonly hasQuery: boolean;
  readonly hasCurrentEntry: boolean;
  readonly searchInputRef: RefObject<HTMLInputElement | null>;
  readonly onSelectNamespace: (next: NamespaceFilter) => void;
  readonly onToggleTab: () => void;
  readonly onRefresh: () => void;
  readonly onCopyCurrentKey: () => void;
  readonly onClearQuery: () => void;
  readonly onToggleShortcuts: () => void;
};

/** Creates the CI cache shortcut registry (`/`, `r`, `t`, `1`-`6`, `j`/`k`, `Enter`, `y`, `Escape`, `?`). */
export function buildCacheShortcutRegistry(
  getActions: () => CacheShortcutActions,
): ShortcutRegistry {
  const registry = createShortcutRegistry({
    target: null,
    groups: ["Navigation", "Scopes", "Blobs", "Help"],
    isBlocked: () => getActions().blocked,
  });

  registry.register([
    {
      id: "ci-cache:search",
      keys: "/",
      description: "Focus filter",
      group: "Navigation",
      run: () => {
        const input = getActions().searchInputRef.current;
        if (input === null) return false;
        input.focus();
        input.select();
        return true;
      },
    },
    {
      id: "ci-cache:refresh",
      keys: "r",
      description: "Refresh telemetry",
      group: "Navigation",
      run: () => {
        getActions().onRefresh();
        return true;
      },
    },
    {
      id: "ci-cache:toggle-tab",
      keys: "t",
      description: "Switch Largest / Recent blobs",
      group: "Navigation",
      run: () => {
        getActions().onToggleTab();
        return true;
      },
    },
    {
      id: "ci-cache:clear-query",
      keys: "Escape",
      description: "Clear active search filter",
      group: "Navigation",
      run: () => {
        const actions = getActions();
        if (!actions.hasQuery) return false;
        actions.onClearQuery();
        return true;
      },
    },
    ...SCOPE_SHORTCUTS.map((item) => ({
      id: `ci-cache:scope:${item.scope}`,
      keys: item.key,
      description: `Scope: ${item.label}`,
      group: "Scopes",
      run: () => {
        getActions().onSelectNamespace(item.scope);
        return true;
      },
    })),
    {
      id: "ci-cache:next-row",
      keys: "j",
      description: "Next blob",
      group: "Blobs",
    },
    {
      id: "ci-cache:prev-row",
      keys: "k",
      description: "Previous blob",
      group: "Blobs",
    },
    {
      id: "ci-cache:inspect-row",
      keys: "Enter",
      description: "Inspect selected blob",
      group: "Blobs",
    },
    {
      id: "ci-cache:copy-key",
      keys: "y",
      description: "Copy selected blob key",
      group: "Blobs",
      run: () => {
        const actions = getActions();
        if (!actions.hasCurrentEntry) return false;
        actions.onCopyCurrentKey();
        return true;
      },
    },
    {
      id: "ci-cache:shortcuts",
      keys: "?",
      description: "Keyboard shortcuts",
      group: "Help",
      run: () => {
        getActions().onToggleShortcuts();
        return true;
      },
    },
  ]);

  return registry;
}

/**
 * Returns the shortcut registry for `ShortcutSheet` and a React 19 ref callback
 * that binds document `keydown` while mounted (zero `useEffect`).
 */
export function useCacheShortcuts(actions: CacheShortcutActions): {
  readonly registry: ShortcutRegistry;
  readonly mountRef: RefCallback<HTMLElement>;
} {
  const {
    blocked,
    hasQuery,
    hasCurrentEntry,
    searchInputRef,
    onSelectNamespace,
    onToggleTab,
    onRefresh,
    onCopyCurrentKey,
    onClearQuery,
    onToggleShortcuts,
  } = actions;

  const registry = useMemo(
    () =>
      buildCacheShortcutRegistry(() => ({
        blocked,
        hasQuery,
        hasCurrentEntry,
        searchInputRef,
        onSelectNamespace,
        onToggleTab,
        onRefresh,
        onCopyCurrentKey,
        onClearQuery,
        onToggleShortcuts,
      })),
    [
      blocked,
      hasCurrentEntry,
      hasQuery,
      onClearQuery,
      onCopyCurrentKey,
      onRefresh,
      onSelectNamespace,
      onToggleShortcuts,
      onToggleTab,
      searchInputRef,
    ],
  );

  const mountRef: RefCallback<HTMLElement> = useCallback(
    (element) => {
      if (element === null) {
        return;
      }
      const controller = new AbortController();
      element.ownerDocument.addEventListener(
        "keydown",
        (event) => {
          registry.handleKeyDown(event);
        },
        { signal: controller.signal },
      );
      return () => {
        controller.abort();
      };
    },
    [registry],
  );

  return { registry, mountRef };
}
