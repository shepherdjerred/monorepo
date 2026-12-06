import { useLayoutEffect } from "react";
import { Undo2, RotateCcw } from "lucide-react";
import { uiStore, useUiSelector } from "#client/app/ui-store.ts";
import { undoPendingMove } from "#client/board/board-decisions.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";
import type { TurnAvailability } from "./turn-availability.ts";

function useUndoShortcut(enabled: boolean, onUndoStep: () => void): void {
  useLayoutEffect(() => {
    if (!enabled) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.shiftKey ||
        event.altKey ||
        (!event.metaKey && !event.ctrlKey) ||
        event.key.toLowerCase() !== "z"
      ) {
        return;
      }
      if (document.querySelector("dialog[open], .seat-handoff")) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      onUndoStep();
    };
    globalThis.addEventListener("keydown", onKeyDown);
    return () => {
      globalThis.removeEventListener("keydown", onKeyDown);
    };
  }, [enabled, onUndoStep]);
}

export function TurnUndoControls({
  state,
  seat,
  flags,
  isMutating,
  onUndo,
}: {
  state: ViewerGameState;
  seat: number;
  flags: TurnAvailability;
  isMutating: boolean;
  onUndo: (mode: "step" | "turn") => void;
}) {
  const drawer = useUiSelector((s) => s.context.activeDrawer);
  const hasDraft = useUiSelector(
    (s) =>
      s.context.pendingMoveSteps.length > 0 ||
      s.context.selectedUnitId !== null,
  );
  const available = flags.canActiveAct && drawer === "none";
  const canStep =
    available && !isMutating && (hasDraft || state.turn.canUndoStep);
  const canTurn = available && !isMutating && state.turn.canUndoTurn;
  const undoStep = () => {
    if (!canStep) return;
    const { pendingMoveSteps, selectedUnitId } = uiStore.getSnapshot().context;
    const latest = pendingMoveSteps.at(-1);
    if (latest) undoPendingMove(state, seat, latest.unitId);
    else if (selectedUnitId === null) onUndo("step");
    else uiStore.trigger.clearMoveDraft();
  };
  useUndoShortcut(canStep, undoStep);
  if (!available) return null;
  return (
    <div className="turn-undo" role="group" aria-label="Undo actions">
      <button
        type="button"
        aria-label="Undo last action"
        title="Undo last action"
        disabled={!canStep}
        onClick={undoStep}
      >
        <Undo2 aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label="Undo turn"
        title="Undo turn"
        disabled={!canTurn}
        onClick={() => {
          onUndo("turn");
        }}
      >
        <RotateCcw aria-hidden="true" />
      </button>
    </div>
  );
}
