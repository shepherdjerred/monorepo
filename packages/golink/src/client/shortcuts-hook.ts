import { useCallback, useMemo, type RefCallback, type RefObject } from "react";
import {
  createShortcutRegistry,
  toast,
  type ShortcutRegistry,
} from "@shepherdjerred/console-ui";
import type { LinkItem } from "#shared/contract.ts";

type GolinkShortcutActions = {
  readonly writesEnabled: boolean;
  readonly currentRow: LinkItem | undefined;
  readonly blocked: boolean;
  readonly searchInputRef: RefObject<HTMLInputElement | null>;
  readonly onNewLink: () => void;
  readonly onEdit: (item: LinkItem) => void;
  readonly onOverride: (item: LinkItem) => void;
  readonly onCopyShortlink: (item: LinkItem) => void;
  readonly onToggleShortcuts: () => void;
};

/** Creates the Golink shortcut registry (`c`, `e`, `y`, `/`, `j`/`k`, `Mod+z`, `?`). */
export function buildGolinkShortcutRegistry(
  getActions: () => GolinkShortcutActions,
): ShortcutRegistry {
  const registry = createShortcutRegistry({
    target: null,
    groups: ["Links", "Navigation", "Help"],
    isBlocked: () => getActions().blocked,
  });
  registry.register([
    {
      id: "golink:create",
      keys: "c",
      description: "New link",
      group: "Links",
      run: () => {
        const actions = getActions();
        if (!actions.writesEnabled) return false;
        actions.onNewLink();
        return true;
      },
    },
    {
      id: "golink:edit",
      keys: "e",
      description: "Edit or override selected link",
      group: "Links",
      run: () => {
        const actions = getActions();
        if (!actions.writesEnabled || actions.currentRow === undefined) {
          return false;
        }
        if (actions.currentRow.kind === "manual") {
          actions.onEdit(actions.currentRow);
        } else {
          actions.onOverride(actions.currentRow);
        }
        return true;
      },
    },
    {
      id: "golink:copy",
      keys: "y",
      description: "Copy selected shortlink URL",
      group: "Links",
      run: () => {
        const actions = getActions();
        if (actions.currentRow === undefined) return false;
        actions.onCopyShortlink(actions.currentRow);
        return true;
      },
    },
    {
      id: "golink:undo",
      keys: "Mod+z",
      description: "Undo last change",
      group: "Links",
      run: () => toast.undoLatest(),
    },
    {
      id: "golink:search",
      keys: "/",
      description: "Focus link search",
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
      id: "golink:next-row",
      keys: "j",
      description: "Next link",
      group: "Navigation",
    },
    {
      id: "golink:prev-row",
      keys: "k",
      description: "Previous link",
      group: "Navigation",
    },
    {
      id: "golink:shortcuts",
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
 * that binds document `keydown` while mounted (no `useEffect` or render-phase ref writes).
 */
export function useGolinkShortcuts(actions: GolinkShortcutActions): {
  readonly registry: ShortcutRegistry;
  readonly mountRef: RefCallback<HTMLElement>;
} {
  const {
    writesEnabled,
    currentRow,
    blocked,
    searchInputRef,
    onNewLink,
    onEdit,
    onOverride,
    onCopyShortlink,
    onToggleShortcuts,
  } = actions;

  const registry = useMemo(
    () =>
      buildGolinkShortcutRegistry(() => ({
        writesEnabled,
        currentRow,
        blocked,
        searchInputRef,
        onNewLink,
        onEdit,
        onOverride,
        onCopyShortlink,
        onToggleShortcuts,
      })),
    [
      blocked,
      currentRow,
      onCopyShortlink,
      onEdit,
      onNewLink,
      onOverride,
      onToggleShortcuts,
      searchInputRef,
      writesEnabled,
    ],
  );

  const mountRef: RefCallback<HTMLElement> = useCallback(
    (element) => {
      if (element === null) return;
      const target = element.ownerDocument;
      const onKeyDown = (event: KeyboardEvent): void => {
        registry.handleKeyDown(event);
      };
      target.addEventListener("keydown", onKeyDown);
      return () => {
        target.removeEventListener("keydown", onKeyDown);
      };
    },
    [registry],
  );

  return { registry, mountRef };
}
