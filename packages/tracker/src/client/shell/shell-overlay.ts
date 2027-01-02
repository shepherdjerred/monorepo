import { useCallback, useState, useSyncExternalStore } from "react";
import { feedback } from "#client/feedback/index.ts";
import {
  clearCreateRequest,
  createRequest,
  openCreateRequest,
} from "#client/hierarchy/hierarchy-actions.ts";
import type { IssuePrefill } from "#client/issues/issue-form.tsx";
import { paletteStore } from "./palette-store.ts";
import type { Overlay } from "./shell-actions.ts";

let paletteWasOpen = paletteStore.isOpen();
paletteStore.subscribe(() => {
  const isOpen = paletteStore.isOpen();
  if (isOpen && !paletteWasOpen) {
    feedback("palette");
  }
  paletteWasOpen = isOpen;
});

export function openNewIssue(next: IssuePrefill = {}) {
  paletteStore.setOpen(false);
  openCreateRequest(next);
}

/** Keeps the last peeked identifier while the dialog animates closed. */
export function useShownPeek(identifier: string | undefined) {
  const [store] = useState(() => {
    let shown = identifier;
    const listeners = new Set<() => void>();
    return {
      getSnapshot: () => shown,
      subscribe: (listener: () => void, next: string | undefined) => {
        listeners.add(listener);
        if (next !== undefined) shown = next;
        return () => {
          listeners.delete(listener);
        };
      },
    };
  });
  const subscribe = useCallback(
    (listener: () => void) => store.subscribe(listener, identifier),
    [store, identifier],
  );
  const shown = useSyncExternalStore(subscribe, store.getSnapshot);
  return identifier ?? shown;
}

const EMPTY_DRAFT: { readonly id: number; readonly prefill: IssuePrefill } = {
  id: 0,
  prefill: {},
};

/** The shell's one open overlay: paletteStore, createRequest, or a local modal. */
export function useOverlay() {
  const paletteOpen = paletteStore.useOpen();
  const activeCreate = createRequest.use();
  const [other, setOther] = useState<Exclude<Overlay, "palette" | "create">>();
  const overlay: Overlay | undefined = paletteOpen
    ? "palette"
    : activeCreate === undefined
      ? other
      : "create";
  const setOverlay = (next: Overlay | undefined) => {
    paletteStore.setOpen(next === "palette");
    if (next === "create") {
      setOther(undefined);
      if (createRequest.get() === undefined) openCreateRequest({});
      return;
    }
    clearCreateRequest();
    setOther(next === "palette" ? undefined : next);
  };
  return [overlay, setOverlay, activeCreate ?? EMPTY_DRAFT] as const;
}
