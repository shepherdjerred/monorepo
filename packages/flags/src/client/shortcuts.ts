import {
  createShortcutRegistry,
  type ShortcutKeyTarget,
  type ShortcutRegistry,
} from "@shepherdjerred/console-ui";

type StepDirection = 1 | -1;

type FlagsShortcutController = {
  readonly registry: ShortcutRegistry;
  readonly isSheetOpen: () => boolean;
  readonly setSheetOpen: (open: boolean) => void;
  readonly subscribeSheet: (listener: () => void) => () => void;
  readonly setStepHandler: (
    handler: ((delta: StepDirection) => boolean) | undefined,
  ) => void;
  readonly setSaveReviewHandler: (handler: (() => boolean) | undefined) => void;
  readonly bindDeploymentScope: (
    node: HTMLElement | null,
  ) => (() => void) | undefined;
  readonly bindEditorScope: (
    node: HTMLElement | null,
  ) => (() => void) | undefined;
  readonly bindStepRef: (
    handler: ((delta: StepDirection, node: HTMLElement) => boolean) | undefined,
  ) => (node: HTMLElement | null) => (() => void) | undefined;
  readonly bindSaveReviewRef: (
    handler: () => boolean,
  ) => (node: HTMLElement | null) => (() => void) | undefined;
};

type FlagsShortcutControllerOptions = {
  readonly target?: ShortcutKeyTarget | null;
  readonly focusFilter?: () => boolean;
  readonly isDialogOpen?: () => boolean;
};

/**
 * Picks the next or previous flag key in a visible list. Without a selection,
 * `j` (+1) picks the first flag and `k` (-1) picks the last. Returns undefined
 * when the list is empty or already at the boundary.
 */
function stepFlagKey(
  flags: readonly { readonly key: string }[],
  currentKey: string | undefined,
  delta: StepDirection,
): string | undefined {
  if (flags.length === 0) return undefined;
  if (currentKey === undefined) {
    return delta === 1 ? flags[0]?.key : flags.at(-1)?.key;
  }
  const index = flags.findIndex((flag) => flag.key === currentKey);
  if (index === -1) {
    return delta === 1 ? flags[0]?.key : flags.at(-1)?.key;
  }
  const nextIndex = Math.max(0, Math.min(flags.length - 1, index + delta));
  if (nextIndex === index) return undefined;
  return flags[nextIndex]?.key;
}

function defaultIsDialogOpen(): boolean {
  return (
    typeof document !== "undefined" &&
    document.querySelector(
      '[role="dialog"]:not([inert]), [role="alertdialog"]:not([inert]), dialog:modal',
    ) !== null
  );
}

function defaultFocusFilter(): boolean {
  if (typeof document === "undefined") return false;
  const input = document.querySelector<HTMLInputElement>(
    'main input[type="search"]',
  );
  if (input === null) return false;
  input.focus();
  input.select();
  return true;
}

/**
 * Creates the Flags console's shortcut registry and sheet state. The registry
 * is the single source of truth for both key handling and `ShortcutSheet`.
 */
function createFlagsShortcutController(
  options: FlagsShortcutControllerOptions = {},
): FlagsShortcutController {
  const focusFilter = options.focusFilter ?? defaultFocusFilter;
  const isDialogOpen = options.isDialogOpen ?? defaultIsDialogOpen;
  let sheetOpen = false;
  const sheetListeners = new Set<() => void>();
  let stepHandler: ((delta: StepDirection) => boolean) | undefined;
  let saveReviewHandler: (() => boolean) | undefined;

  function setSheetOpen(next: boolean): void {
    if (sheetOpen === next) return;
    sheetOpen = next;
    for (const listener of sheetListeners) listener();
  }

  const registry = createShortcutRegistry({
    ...(options.target === undefined ? {} : { target: options.target }),
    groups: ["Deployment", "Editor", "Global"],
  });

  registry.register([
    {
      id: "flags-next",
      keys: "j",
      description: "Next flag",
      group: "Deployment",
      scope: "deployment",
      run: () => stepHandler?.(1) ?? false,
    },
    {
      id: "flags-previous",
      keys: "k",
      description: "Previous flag",
      group: "Deployment",
      scope: "deployment",
      run: () => stepHandler?.(-1) ?? false,
    },
    {
      id: "flags-save-review",
      keys: "Mod+S",
      description: "Review save",
      group: "Editor",
      scope: "editor",
      anywhere: true,
      run: () => {
        if (isDialogOpen()) return false;
        return saveReviewHandler?.() ?? false;
      },
    },
    {
      id: "flags-focus-filter",
      keys: "/",
      description: "Focus filter",
      group: "Global",
      run: () => focusFilter(),
    },
    {
      id: "flags-shortcuts-help",
      keys: "?",
      description: "Show keyboard shortcuts",
      group: "Global",
      run: () => {
        setSheetOpen(!sheetOpen);
        return true;
      },
    },
    {
      id: "flags-palette",
      keys: "Mod+K",
      description: "Open command palette",
      group: "Global",
    },
    {
      id: "flags-sidebar",
      keys: "[",
      description: "Toggle sidebar",
      group: "Global",
    },
  ]);

  const bindScope =
    (scope: string) =>
    (node: HTMLElement | null): (() => void) | undefined =>
      node === null ? undefined : registry.activateScope(scope);

  return {
    registry,
    isSheetOpen: () => sheetOpen,
    setSheetOpen,
    subscribeSheet: (listener) => {
      sheetListeners.add(listener);
      return () => {
        sheetListeners.delete(listener);
      };
    },
    setStepHandler: (handler) => {
      stepHandler = handler;
    },
    setSaveReviewHandler: (handler) => {
      saveReviewHandler = handler;
    },
    bindDeploymentScope: bindScope("deployment"),
    bindEditorScope: bindScope("editor"),
    bindStepRef: (handler) => (node) => {
      if (node === null || handler === undefined) {
        stepHandler = undefined;
        return;
      }
      stepHandler = (delta) => handler(delta, node);
      return () => {
        stepHandler = undefined;
      };
    },
    bindSaveReviewRef: (handler) => (node) => {
      if (node === null) {
        saveReviewHandler = undefined;
        return;
      }
      saveReviewHandler = handler;
      return () => {
        saveReviewHandler = undefined;
      };
    },
  };
}

/** App-wide shortcut controller; module-scoped so React needs no `useEffect`. */
export const flagsShortcuts = {
  ...createFlagsShortcutController(),
  create: createFlagsShortcutController,
  stepFlagKey,
} as const;
