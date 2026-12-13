import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { FACTIONS } from "#engine/data/factions.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";

export type BoardPicker = {
  readonly eligibleHexIds: readonly string[];
  readonly selectedHexIds?: readonly string[];
  readonly label?: string;
  readonly priority?: number;
  readonly badges?: Readonly<Record<string, string>>;
  readonly onPick: (hexId: string) => void;
  readonly onDecrease?: (hexId: string) => void;
  readonly onCancel?: () => void;
};

const pickers = new Map<symbol, BoardPicker>();
const moveOwners = new Set<symbol>();
const listeners = new Set<() => void>();
let snapshot: {
  readonly picker: BoardPicker | null;
  readonly moving: boolean;
} = {
  picker: null,
  moving: false,
};

function publish(): void {
  let picker: BoardPicker | null = null;
  for (const entry of pickers.values()) {
    if (picker === null || (entry.priority ?? 0) >= (picker.priority ?? 0))
      picker = entry;
  }
  const moving = picker === null && moveOwners.size > 0;
  if (snapshot.picker === picker && snapshot.moving === moving) return;
  snapshot = { picker, moving };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useBoardInteraction() {
  return useSyncExternalStore(subscribe, () => snapshot);
}

export function useBoardPicker(picker: BoardPicker | null): void {
  const latest = useRef(picker);
  latest.current = picker;
  const key =
    picker === null
      ? null
      : JSON.stringify([
          picker.eligibleHexIds,
          picker.selectedHexIds,
          picker.label,
          picker.badges,
          picker.priority,
          Boolean(picker.onDecrease),
          Boolean(picker.onCancel),
        ]);
  useLayoutEffect(() => {
    const current = latest.current;
    if (current === null) return;
    const owner = Symbol();
    pickers.set(owner, {
      ...current,
      onPick: (id) => latest.current?.onPick(id),
      ...(current.onDecrease
        ? { onDecrease: (id: string) => latest.current?.onDecrease?.(id) }
        : {}),
      ...(current.onCancel
        ? { onCancel: () => latest.current?.onCancel?.() }
        : {}),
    });
    publish();
    return () => {
      pickers.delete(owner);
      publish();
    };
  }, [key]);
}

export function useBoardMoveMode(enabled: boolean): void {
  useLayoutEffect(() => {
    if (!enabled) return;
    const owner = Symbol();
    moveOwners.add(owner);
    publish();
    return () => {
      moveOwners.delete(owner);
      publish();
    };
  }, [enabled]);
}

type FocusRequest =
  | { readonly seat: number }
  | { readonly hexIds: readonly string[] };
const focusListeners = new Set<(request: FocusRequest) => void>();

export function focusBoardHexes(hexIds: readonly string[]): void {
  for (const listener of focusListeners) listener({ hexIds });
}

export function focusFactionOnBoard(seatIndex: number): void {
  for (const listener of focusListeners) listener({ seat: seatIndex });
}

export function factionHexes(
  state: ViewerGameState,
  seat: number,
): readonly string[] {
  const player = state.players[seat];
  if (!player) return [];
  const ids = new Set([FACTIONS[player.faction].homeBaseHexId]);
  for (const unit of Object.values(state.units)) {
    if (unit.ownerSeat === seat && unit.location !== null)
      ids.add(unit.location);
  }
  return [...ids];
}

export function subscribeBoardFocus(
  listener: (request: FocusRequest) => void,
): () => void {
  focusListeners.add(listener);
  return () => {
    focusListeners.delete(listener);
  };
}
