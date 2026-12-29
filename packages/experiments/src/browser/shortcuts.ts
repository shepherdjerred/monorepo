import {
  createShortcutRegistry,
  isContextMenuKey,
  type ShortcutRegistry,
} from "@shepherdjerred/console-ui";

import type { ExperimentSummary } from "@shepherdjerred/experiments/contract";
import {
  EXPERIMENTS_PATH,
  NEW_EXPERIMENT_PATH,
  experimentRef,
} from "./presentation.tsx";

const NAV_SHORTCUTS = [
  {
    id: "nav-all",
    keys: "g a",
    description: "Go to All experiments",
    href: EXPERIMENTS_PATH,
  },
  {
    id: "nav-due",
    keys: "g d",
    description: "Go to Due for review",
    href: `${EXPERIMENTS_PATH}?view=due`,
  },
  {
    id: "nav-running",
    keys: "g r",
    description: "Go to Running",
    href: `${EXPERIMENTS_PATH}?view=running`,
  },
  {
    id: "nav-drafts",
    keys: "g f",
    description: "Go to Drafts",
    href: `${EXPERIMENTS_PATH}?view=drafts`,
  },
  {
    id: "nav-new",
    keys: "n",
    description: "New experiment",
    href: NEW_EXPERIMENT_PATH,
  },
] as const;

const LIST_SHORTCUTS = [
  { id: "list-next-row", keys: "j", description: "Next experiment row" },
  { id: "list-prev-row", keys: "k", description: "Previous experiment row" },
  {
    id: "list-open-row",
    keys: "Enter",
    description: "Open selected experiment",
  },
] as const;

function createRegistry(): ShortcutRegistry {
  return createShortcutRegistry({
    groups: ["Navigation", "List", "General"],
  });
}

function focusSearch(): boolean {
  if (!("document" in globalThis)) return false;
  const input =
    globalThis.document.querySelector<HTMLInputElement>('input[name="q"]');
  if (input === null) return false;
  input.focus();
  input.select();
  return true;
}

function showCommand(
  item: Pick<ExperimentSummary, "id" | "identifier">,
): string {
  return `toolkit experiments show ${experimentRef(item)}`;
}

/**
 * Registers Experiments' global keyboard shortcuts on `registry` and returns
 * its cleanup function. Wired through a React 19 ref callback (no `useEffect`).
 */
function register(
  registry: ShortcutRegistry,
  handlers: {
    readonly navigate: (href: string) => void;
    readonly focusSearch: () => void;
    readonly openShortcuts: () => void;
  },
): () => void {
  const { navigate, focusSearch: onFocusSearch, openShortcuts } = handlers;
  return registry.register([
    ...NAV_SHORTCUTS.map((item) => ({
      id: item.id,
      keys: item.keys,
      description: item.description,
      group: "Navigation",
      run: () => {
        navigate(item.href);
      },
    })),
    ...LIST_SHORTCUTS.map((item) => ({ ...item, group: "List" })),
    {
      id: "experiments-search",
      keys: "/",
      description: "Focus experiment search",
      group: "General",
      run: onFocusSearch,
    },
    {
      id: "experiments-palette",
      keys: "Mod+K",
      description: "Open command palette",
      group: "General",
    },
    {
      id: "experiments-shortcuts",
      keys: "?",
      description: "Keyboard shortcuts",
      group: "General",
      run: openShortcuts,
    },
  ]);
}

const ACTIVE_ROW_SELECTOR = "tr[data-current][data-key]";

type RowDataset = {
  readonly dataset: Readonly<Record<string, string | undefined>>;
};

type RowQueryRoot = {
  readonly querySelector: (selector: string) => Element | RowDataset | null;
};

type ContextMenuKeyEvent = {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly preventDefault: () => void;
  readonly stopPropagation: () => void;
};

type DispatchableRow = {
  readonly getBoundingClientRect: () => {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  };
  readonly dispatchEvent: (event: Event) => boolean;
};

function datasetRowKey(node: Element | RowDataset | null): string | null {
  if (node === null || !("dataset" in node)) return null;
  const key = node.dataset["key"];
  return typeof key === "string" && key !== "" ? key : null;
}

function resolveRowKey(
  target: Element | RowDataset | null,
  root: RowQueryRoot | null,
): string | null {
  return (
    datasetRowKey(target) ??
    datasetRowKey(root?.querySelector(ACTIVE_ROW_SELECTOR) ?? null)
  );
}

function retargetRowContextMenu(
  event: ContextMenuKeyEvent,
  root: {
    readonly querySelector: (
      selector: string,
    ) => Element | DispatchableRow | null;
  } | null,
): boolean {
  if (!isContextMenuKey(event)) return false;
  const activeRow = root?.querySelector(ACTIVE_ROW_SELECTOR) ?? null;
  if (
    activeRow === null ||
    !("getBoundingClientRect" in activeRow) ||
    !("dispatchEvent" in activeRow)
  ) {
    return false;
  }
  event.preventDefault();
  event.stopPropagation();
  const { left, top, width, height } = activeRow.getBoundingClientRect();
  const x = left + Math.min(16, width / 2);
  const y = top + Math.min(height, 28);
  const synthetic =
    typeof MouseEvent === "function"
      ? new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: y,
        })
      : Object.assign(
          new Event("contextmenu", { bubbles: true, cancelable: true }),
          {
            clientX: x,
            clientY: y,
          },
        );
  activeRow.dispatchEvent(synthetic);
  return true;
}

export const experimentShortcuts = {
  createRegistry,
  register,
  focusSearch,
  showCommand,
  resolveRowKey,
  retargetRowContextMenu,
} as const;
