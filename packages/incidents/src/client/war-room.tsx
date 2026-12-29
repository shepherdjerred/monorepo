/**
 * War-room keyboard shortcuts (`c`, `u`, `j`/`k`, `Mod+Enter`, `?`
 * `ShortcutSheet`) and `sessionStorage` draft persistence for the incident
 * update composer.
 *
 * Uses React 19 ref cleanup callbacks for shortcut registration (zero
 * `useEffect` calls).
 */
import {
  ShortcutSheet,
  createShortcutRegistry,
  type ShortcutRegistry,
} from "@shepherdjerred/console-ui";
import { useCallback, useState } from "react";

export const UPDATE_COMPOSER_SELECTOR = "[data-incident-update-composer]";
const DRAFT_PREFIX = "incidents:update-draft:";

export const incidentsShortcuts = createShortcutRegistry({
  groups: ["War room", "Navigation", "General"],
});

export type FocusableComposer = {
  readonly focus: () => void;
  readonly scrollIntoView?: (options?: ScrollIntoViewOptions) => void;
};

export type ComposerRoot = {
  readonly querySelector: (selector: string) => FocusableComposer | null;
};

/** Focuses the detail page's update composer textarea when present. */
export function focusUpdateComposer(
  root: ComposerRoot | undefined = typeof document === "undefined"
    ? undefined
    : document,
): boolean {
  if (root === undefined) return false;
  const textarea = root.querySelector(UPDATE_COMPOSER_SELECTOR);
  if (textarea === null) return false;
  textarea.focus();
  textarea.scrollIntoView?.({ block: "center" });
  return true;
}

export function registerListShortcuts(
  registry: ShortcutRegistry,
  handlers: {
    readonly onDeclare: () => void;
    readonly openShortcuts: () => void;
  },
): () => void {
  return registry.register([
    {
      id: "incidents-declare",
      keys: "c",
      description: "Declare incident",
      group: "War room",
      run: () => {
        handlers.onDeclare();
      },
    },
    {
      id: "incidents-next-row",
      keys: "j",
      description: "Next incident",
      group: "Navigation",
    },
    {
      id: "incidents-prev-row",
      keys: "k",
      description: "Previous incident",
      group: "Navigation",
    },
    {
      id: "incidents-open-row",
      keys: "Enter",
      description: "Open selected incident",
      group: "Navigation",
    },
    {
      id: "incidents-help",
      keys: "?",
      description: "Keyboard shortcuts",
      group: "General",
      run: () => {
        handlers.openShortcuts();
      },
    },
  ]);
}

export function registerDetailShortcuts(
  registry: ShortcutRegistry,
  handlers: {
    readonly onDeclare: () => void;
    readonly openShortcuts: () => void;
    readonly onFocusUpdate?: () => boolean;
  },
): () => void {
  const onFocusUpdate = handlers.onFocusUpdate ?? (() => focusUpdateComposer());
  return registry.register([
    {
      id: "incidents-declare",
      keys: "c",
      description: "Declare incident",
      group: "War room",
      run: () => {
        handlers.onDeclare();
      },
    },
    {
      id: "incidents-focus-update",
      keys: "u",
      description: "Focus update composer",
      group: "War room",
      run: () => onFocusUpdate(),
    },
    {
      id: "incidents-post-update",
      keys: "Mod+Enter",
      description: "Post update",
      group: "War room",
    },
    {
      id: "incidents-help",
      keys: "?",
      description: "Keyboard shortcuts",
      group: "General",
      run: () => {
        handlers.openShortcuts();
      },
    },
  ]);
}

/**
 * Registers list or detail war-room shortcuts via a React 19 ref cleanup
 * callback (zero `useEffect`) and renders the `?` `ShortcutSheet`.
 */
export function IncidentShortcutHost({
  mode,
  onDeclare,
}: {
  readonly mode: "list" | "detail";
  readonly onDeclare: () => void;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const openShortcuts = useCallback((): void => {
    setOpen(true);
  }, []);
  const hostRef = useCallback(
    (node: HTMLSpanElement | null) => {
      if (node === null) return;
      return mode === "list"
        ? registerListShortcuts(incidentsShortcuts, {
            onDeclare,
            openShortcuts,
          })
        : registerDetailShortcuts(incidentsShortcuts, {
            onDeclare,
            openShortcuts,
          });
    },
    [mode, onDeclare, openShortcuts],
  );
  return (
    <>
      <span ref={hostRef} hidden />
      <ShortcutSheet
        open={open}
        onOpenChange={setOpen}
        registry={incidentsShortcuts}
      />
    </>
  );
}

export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultSessionStorage(): DraftStorage | null {
  try {
    return "sessionStorage" in globalThis ? globalThis.sessionStorage : null;
  } catch {
    return null;
  }
}

export function draftKeyFor(identifier: string): string {
  return `${DRAFT_PREFIX}${identifier}`;
}

export function readSessionDraft(
  key: string,
  storage: DraftStorage | null = defaultSessionStorage(),
): string {
  if (storage === null) return "";
  try {
    return storage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

export function writeSessionDraft(
  key: string,
  value: string,
  storage: DraftStorage | null = defaultSessionStorage(),
): void {
  if (storage === null) return;
  try {
    if (value === "") {
      storage.removeItem(key);
    } else {
      storage.setItem(key, value);
    }
  } catch {
    // Ignore quota or private-mode storage errors; React state still holds the draft.
  }
}

export function clearSessionDraft(
  key: string,
  storage: DraftStorage | null = defaultSessionStorage(),
): void {
  if (storage === null) return;
  try {
    storage.removeItem(key);
  } catch {
    // Ignore storage removal errors.
  }
}

/**
 * `sessionStorage`-backed draft state with zero `useEffect` calls. Survives
 * accidental navigation or refresh and clears cleanly on submit.
 */
export function useSessionDraft(
  key: string,
): readonly [string, (next: string) => void, () => void] {
  const [state, setState] = useState<{
    readonly key: string;
    readonly value: string;
  }>(() => ({ key, value: readSessionDraft(key) }));

  const value = state.key === key ? state.value : readSessionDraft(key);

  const setDraft = useCallback(
    (next: string): void => {
      writeSessionDraft(key, next);
      setState({ key, value: next });
    },
    [key],
  );

  const clearDraft = useCallback((): void => {
    clearSessionDraft(key);
    setState({ key, value: "" });
  }, [key]);

  return [value, setDraft, clearDraft] as const;
}
