import { useMemo, useSyncExternalStore } from "react";
import { z } from "zod";
import type {
  OperatorConsoleSurface,
  PlatformSurfaces,
} from "@shepherdjerred/console-ui/components/shell/platform-surfaces-data.ts";

/** Per-origin `localStorage` key holding the last known hidden console ids. */
export const HIDDEN_CONSOLES_STORAGE_KEY = "ops-hidden-consoles-v1";

/** How long a saved answer still counts while Hub does not answer. */
export const HIDDEN_CONSOLES_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const NONE: readonly string[] = [];
const StoredAnswer = z.object({
  savedAt: z.number(),
  ids: z.array(z.string()),
});
type Answer = Readonly<z.infer<typeof StoredAnswer>>;

type HiddenConsolesStorage = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
>;

export type HiddenConsolesStore = {
  readonly ids: () => readonly string[];
  /** Hub answered; an empty list hides nothing. */
  readonly set: (ids: readonly string[]) => void;
  /** Hub did not answer: a recent answer stays, an old one is dropped. */
  readonly keepRecent: () => void;
  readonly subscribe: (listener: () => void) => () => void;
};

function defaultStorage(): HiddenConsolesStorage | null {
  try {
    return "localStorage" in globalThis ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

function readStored(storage: HiddenConsolesStorage | null): Answer | null {
  try {
    const raw = storage?.getItem(HIDDEN_CONSOLES_STORAGE_KEY) ?? null;
    if (raw === null) return null;
    const parsed = StoredAnswer.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    // Blocked or corrupt storage hides nothing.
    return null;
  }
}

/**
 * The console ids the switchers leave out. It starts from the last recent
 * answer, so a hidden entry does not flash while Hub is asked again.
 */
export function createHiddenConsolesStore(
  storage: HiddenConsolesStorage | null = defaultStorage(),
  now: () => number = Date.now,
): HiddenConsolesStore {
  // A save time in the future, after a clock change, is not recent either.
  const recent = (answer: Answer | null): Answer | null => {
    if (answer === null) return null;
    const age = now() - answer.savedAt;
    return age >= 0 && age < HIDDEN_CONSOLES_MAX_AGE_MS ? answer : null;
  };
  let answer = recent(readStored(storage));
  let current = answer?.ids ?? NONE;
  const listeners = new Set<() => void>();

  function show(ids: readonly string[]): void {
    if (
      ids.length === current.length &&
      ids.every((id, index) => id === current[index])
    ) {
      return;
    }
    current = ids;
    for (const listener of listeners) listener();
  }

  function set(ids: readonly string[]): void {
    answer = ids.length === 0 ? null : { savedAt: now(), ids: [...ids] };
    try {
      if (answer === null) {
        storage?.removeItem(HIDDEN_CONSOLES_STORAGE_KEY);
      } else {
        storage?.setItem(HIDDEN_CONSOLES_STORAGE_KEY, JSON.stringify(answer));
      }
    } catch {
      // A full or blocked store keeps the answer for this visit only.
    }
    show(answer?.ids ?? NONE);
  }

  return {
    ids: () => current,
    set,
    keepRecent: () => {
      // Another tab may have saved a newer answer since this one last looked.
      const saved = recent(readStored(storage));
      const own = recent(answer);
      if (saved !== null && (own === null || saved.savedAt > own.savedAt)) {
        answer = saved;
        show(saved.ids);
      } else if (own === null) {
        set(NONE);
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The page's shared store, read by the rail, drawer and command palette. */
export const hiddenConsoles = createHiddenConsolesStore();

function noneHidden(): readonly string[] {
  return NONE;
}

/** The console ids every list of consoles leaves out. */
export function useHiddenConsoles(): readonly string[] {
  return useSyncExternalStore(
    hiddenConsoles.subscribe,
    hiddenConsoles.ids,
    noneHidden,
  );
}

/**
 * The operator consoles a switcher lists. Only switchers use it: return links,
 * host lookups and direct URLs keep reading the whole surface inventory.
 */
export function useSwitcherConsoles(
  surfaces: PlatformSurfaces,
): readonly OperatorConsoleSurface[] {
  const hidden = useHiddenConsoles();
  return useMemo(
    () =>
      surfaces.operatorConsoles.filter((entry) => !hidden.includes(entry.id)),
    [hidden, surfaces],
  );
}
