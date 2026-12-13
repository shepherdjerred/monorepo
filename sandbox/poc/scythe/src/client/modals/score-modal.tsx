import { useId } from "react";
import { ScoreCalculator } from "./score-calculator.tsx";
import { GameDialog } from "./game-dialog.tsx";
import type { ViewerGameState } from "#engine/types/projection.ts";

export function ScoreModal({
  state,
  onClose,
}: {
  state: ViewerGameState;
  onClose: () => void;
}) {
  const id = useId();
  return (
    <GameDialog
      className="tracks-dialog scores-open"
      aria-labelledby={id}
      onDismiss={onClose}
    >
      <div className="dialog-header">
        <h1 id={id}>Score calculator</h1>
        <button type="button" className="btn btn-sm" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="dialog-body">
        <ScoreCalculator state={state} />
      </div>
    </GameDialog>
  );
}
