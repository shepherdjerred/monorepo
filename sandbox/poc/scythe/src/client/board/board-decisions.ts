import type { BoardPicker } from "#client/app/board-interaction.ts";
import { uiStore } from "#client/app/ui-store.ts";
import {
  computeMoveContext,
  toBoardStateForMovement,
} from "#client/board/board-state.ts";
import { executeMoveSteps } from "#engine/actions/move.ts";
import {
  computeReachableHexes,
  type ReachableDestination,
} from "#engine/rules/movement.ts";
import type { MoveStepInput } from "#engine/types/commands.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";
import type { CanonicalGameState } from "#engine/types/state.ts";

export type BoardDecision = {
  readonly state: ViewerGameState;
  readonly activeSeat: number;
  readonly picker: BoardPicker | null;
  readonly moving: boolean;
  readonly pendingMoveSteps: readonly MoveStepInput[];
  readonly selectedUnitId: string | null;
  readonly pendingCarriedWorkerIds: readonly string[];
  readonly pendingCarriedResourceIds: readonly string[];
};

export function previewMoves(
  input: Pick<BoardDecision, "state" | "activeSeat" | "pendingMoveSteps">,
  expectedOrigins?: ReadonlyMap<string, string>,
): {
  readonly board: CanonicalGameState;
  readonly origins: ReadonlyMap<string, string>;
  readonly invalidSteps: readonly string[];
  readonly remainingSteps: ReadonlyMap<string, number>;
} {
  let board = toBoardStateForMovement(input.state);
  const invalidSteps: string[] = [];
  const remainingSteps = new Map<string, number>();
  const origins = new Map<string, string>();
  const { isFactoryMove, maxUnits } = computeMoveContext(
    input.state,
    input.activeSeat,
  );
  for (const step of input.pendingMoveSteps) {
    const start = board.units[step.unitId]?.location;
    if (
      start == null ||
      (expectedOrigins && expectedOrigins.get(step.unitId) !== start)
    ) {
      invalidSteps.push(step.unitId);
      continue;
    }
    try {
      const result = executeMoveSteps(
        board,
        input.activeSeat,
        {
          steps: [step],
          maxUnits,
          isFactoryMove,
        },
        [],
      );
      board = result.nextState;
      origins.set(step.unitId, start);
      remainingSteps.set(
        step.unitId,
        result.remainingSteps.get(step.unitId) ?? 0,
      );
    } catch {
      // A prior edit or a newer authoritative snapshot can invalidate this draft.
      invalidSteps.push(step.unitId);
    }
  }
  return { board, origins, invalidSteps, remainingSteps };
}

export function visibleBoardAtDraft(
  input: BoardDecision,
  draft?: ReturnType<typeof previewMoves> | null,
): ViewerGameState {
  if (!input.moving || input.pendingMoveSteps.length === 0) return input.state;
  const { board } = draft ?? previewMoves(input);
  return { ...input.state, units: board.units, resources: board.resources };
}

export function availableMovers(input: BoardDecision, hexId: string) {
  const used = new Set(input.pendingMoveSteps.map((step) => step.unitId));
  return Object.values(previewMoves(input).board.units).filter(
    (unit) =>
      unit.location === hexId &&
      unit.ownerSeat === input.activeSeat &&
      !used.has(unit.id),
  );
}

/** Replay the remaining routes so cargo released by this undo returns to its actual location. */
export function undoPendingMove(
  state: ViewerGameState,
  activeSeat: number,
  unitId: string,
): string | null {
  const context = uiStore.getSnapshot().context;
  const { origins } = previewMoves({
    state,
    activeSeat,
    pendingMoveSteps: context.pendingMoveSteps,
  });
  const steps = context.pendingMoveSteps.filter((s) => s.unitId !== unitId);
  const { board, invalidSteps } = previewMoves(
    {
      state,
      activeSeat,
      pendingMoveSteps: steps,
    },
    origins,
  );
  const selected =
    context.selectedUnitId === null
      ? undefined
      : board.units[context.selectedUnitId];
  const retain =
    selected !== undefined &&
    selected.id !== unitId &&
    !invalidSteps.includes(selected.id) &&
    selected.location === context.selectedHexId;
  uiStore.trigger.restoreMoveDraft({
    draft: {
      pendingMoveSteps: steps.filter((s) => !invalidSteps.includes(s.unitId)),
      selectedUnitId: retain ? selected.id : null,
      selectedHexId: retain ? selected.location : null,
      pendingCarriedWorkerIds: retain
        ? context.pendingCarriedWorkerIds.filter(
            (id) => board.units[id]?.location === selected.location,
          )
        : [],
      pendingCarriedResourceIds: retain
        ? context.pendingCarriedResourceIds.filter(
            (id) => board.resources[id]?.hexId === selected.location,
          )
        : [],
    },
  });
  return board.units[unitId]?.location ?? null;
}

export function reachableForDraft(input: BoardDecision) {
  if (!input.moving || input.selectedUnitId === null)
    return new Map<string, ReachableDestination>();
  const ctx = computeMoveContext(input.state, input.activeSeat);
  const preview = previewMoves(input);
  return computeReachableHexes(
    preview.board,
    input.activeSeat,
    input.selectedUnitId,
    {
      isFactoryMove: ctx.isFactoryMove,
      ...(preview.remainingSteps.has(input.selectedUnitId)
        ? {
            remainingSteps:
              preview.remainingSteps.get(input.selectedUnitId) ?? 0,
          }
        : {}),
      hasCarryCargo:
        input.pendingCarriedWorkerIds.length +
          input.pendingCarriedResourceIds.length >
        0,
    },
  );
}

export function movementSegments(
  state: ViewerGameState,
  steps: readonly MoveStepInput[],
) {
  return steps.flatMap((step) => {
    const start = state.units[step.unitId]?.location;
    if (start == null) return [];
    const route = [
      start,
      ...(step.via ?? []).map((leg) => leg.toHexId),
      step.toHexId,
    ];
    return route.slice(1).map((to, i) => ({ from: route[i] ?? start, to }));
  });
}

export function handleBoardSelection(
  input: BoardDecision,
  hexId: string,
  unitId?: string,
): void {
  if (input.picker !== null) {
    if (input.picker.eligibleHexIds.includes(hexId)) input.picker.onPick(hexId);
    return;
  }
  if (
    input.moving &&
    input.selectedUnitId !== null &&
    previewMoves(input).board.units[input.selectedUnitId]?.location === hexId &&
    (unitId === undefined || unitId === input.selectedUnitId)
  ) {
    uiStore.trigger.selectHex({ hexId });
    uiStore.trigger.selectUnit({ unitId: null });
    return;
  }
  if (
    input.moving &&
    input.selectedUnitId !== null &&
    reachableForDraft(input).has(hexId)
  ) {
    const current = input.pendingMoveSteps.find(
      (s) => s.unitId === input.selectedUnitId,
    );
    uiStore.trigger.addMoveStep({
      step: {
        unitId: input.selectedUnitId,
        ...(current
          ? {
              via: [
                ...(current.via ?? []),
                {
                  toHexId: current.toHexId,
                  carriedWorkerIds: current.carriedWorkerIds,
                  carriedResourceIds: current.carriedResourceIds,
                },
              ],
            }
          : {}),
        toHexId: hexId,
        carriedResourceIds: [...input.pendingCarriedResourceIds],
        carriedWorkerIds: [...input.pendingCarriedWorkerIds],
      },
    });
    return;
  }
  uiStore.trigger.selectHex({ hexId });
  if (!input.moving) return;
  const ctx = computeMoveContext(input.state, input.activeSeat);
  const movers = availableMovers(input, hexId);
  const unit =
    unitId === undefined && movers.length === 1
      ? movers[0]
      : movers.find((u) => u.id === unitId);
  uiStore.trigger.selectUnit({
    unitId:
      unit && input.pendingMoveSteps.length < ctx.maxUnits ? unit.id : null,
  });
}
