import { Undo2 } from "lucide-react";
import { uiStore } from "#client/app/ui-store.ts";
import type { BoardDecision } from "#client/board/board-decisions.ts";
import type { MoveStepInput } from "#engine/types/commands.ts";

function continueRoute(step: MoveStepInput) {
  uiStore.trigger.selectHex({ hexId: step.toHexId });
  uiStore.trigger.selectUnit({ unitId: step.unitId });
  uiStore.trigger.setPendingCarriedWorkers({
    workerIds: step.carriedWorkerIds,
  });
  uiStore.trigger.setPendingCarriedResources({
    resourceIds: step.carriedResourceIds,
  });
}

export function StagedMoves({
  input,
  steps,
  remaining,
  onUndo,
}: {
  input: BoardDecision;
  steps: readonly MoveStepInput[];
  remaining: ReadonlyMap<string, number> | undefined;
  onUndo: (id: string, keyboard: boolean) => void;
}) {
  const kinds: string[] = steps.map(
    (s) => input.state.units[s.unitId]?.kind ?? "unit",
  );
  return (
    <ul className="territory-staged" aria-label="Staged movement">
      {steps.map((step, index) => {
        const kind = kinds[index] ?? "unit";
        const unique = kinds.indexOf(kind) === kinds.lastIndexOf(kind);
        const unitLabel = unique ? kind : kind + " " + String(index + 1);
        const extend =
          step === input.pendingMoveSteps.at(-1) &&
          input.selectedUnitId !== step.unitId &&
          (remaining?.get(step.unitId) ?? 0) > 0;
        return (
          <li key={step.unitId}>
            <button
              type="button"
              aria-description={
                "Return the " +
                unitLabel +
                " and its cargo to their previous territories."
              }
              onClick={(event) => {
                onUndo(step.unitId, event.detail === 0);
              }}
            >
              <Undo2 size={13} aria-hidden="true" />
              {steps.length === 1 ? "Undo move" : "Undo " + unitLabel}
            </button>
            {extend && (
              <button
                type="button"
                onClick={() => {
                  continueRoute(step);
                }}
              >
                Continue route
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
