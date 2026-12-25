import { useState } from "react";

/**
 * The highlighted option of a palette list, held by item and not by position,
 * because the list can change under it. `null` is the first option, whichever
 * that is; so is any highlight set under another `listKey`.
 */
export function usePaletteHighlight(
  listKey: string,
  items: readonly { readonly id: string }[],
): {
  /** -1, so Enter opens nothing, once the highlighted option has left. */
  readonly active: number;
  readonly setHighlighted: (id: string | null) => void;
} {
  const [highlight, setHighlight] = useState<{
    readonly key: string;
    readonly id: string | null;
  }>({ key: listKey, id: null });
  const highlighted = highlight.key === listKey ? highlight.id : null;
  return {
    active:
      highlighted === null
        ? Math.min(0, items.length - 1)
        : items.findIndex((item) => item.id === highlighted),
    setHighlighted: (id) => {
      setHighlight({ key: listKey, id });
    },
  };
}
