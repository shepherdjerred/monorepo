import {
  createShortcutRegistry,
  type ShortcutRegistry,
} from "@shepherdjerred/console-ui";
import type { CatalogFilter } from "./model.ts";

export function createChartsShortcutRegistry(): ShortcutRegistry {
  return createShortcutRegistry({
    groups: ["Navigation", "Catalog", "General"],
  });
}

export type ChartsShortcutHandlers = {
  readonly onFilterChange: (filter: CatalogFilter) => void;
  readonly onFocusSearch: () => void;
  readonly onMoveSelection: (delta: 1 | -1) => void;
  readonly onInspectSelected: () => boolean;
  readonly onToggleExpandSelected: () => boolean;
  readonly onRefresh: () => void;
  readonly onOpenShortcuts: () => void;
};

export function registerChartsShortcuts(
  registry: ShortcutRegistry,
  handlers: ChartsShortcutHandlers,
): () => void {
  return registry.register([
    {
      id: "charts:go-all",
      keys: "g a",
      description: "Show all charts",
      group: "Navigation",
      run: () => {
        handlers.onFilterChange("all");
      },
    },
    {
      id: "charts:go-first-party",
      keys: "g f",
      description: "Show first-party charts",
      group: "Navigation",
      run: () => {
        handlers.onFilterChange("first-party");
      },
    },
    {
      id: "charts:go-upstream",
      keys: "g u",
      description: "Show upstream mirrors",
      group: "Navigation",
      run: () => {
        handlers.onFilterChange("upstream");
      },
    },
    {
      id: "charts:search",
      keys: "/",
      description: "Focus chart search",
      group: "Catalog",
      run: () => {
        handlers.onFocusSearch();
      },
    },
    {
      id: "charts:next-row",
      keys: "j",
      description: "Next chart row",
      group: "Catalog",
      run: () => {
        handlers.onMoveSelection(1);
      },
    },
    {
      id: "charts:prev-row",
      keys: "k",
      description: "Previous chart row",
      group: "Catalog",
      run: () => {
        handlers.onMoveSelection(-1);
      },
    },
    {
      id: "charts:inspect-open",
      keys: "o",
      description: "Inspect selected chart",
      group: "Catalog",
      run: () => handlers.onInspectSelected(),
    },
    {
      id: "charts:inspect-enter",
      keys: "Enter",
      description: "Inspect selected chart",
      group: "Catalog",
      sheet: false,
      run: () => handlers.onInspectSelected(),
    },
    {
      id: "charts:toggle-expand",
      keys: "e",
      description: "Expand or collapse chart releases",
      group: "Catalog",
      run: () => handlers.onToggleExpandSelected(),
    },
    {
      id: "charts:refresh",
      keys: "r",
      description: "Refresh catalog",
      group: "General",
      run: () => {
        handlers.onRefresh();
      },
    },
    {
      id: "charts:palette",
      keys: "Mod+K",
      description: "Open command palette",
      group: "General",
    },
    {
      id: "charts:help",
      keys: "?",
      description: "Show keyboard shortcuts",
      group: "General",
      run: () => {
        handlers.onOpenShortcuts();
      },
    },
  ]);
}
