import { applyCommand } from "#engine/core/apply.ts";
import {
  createInitialGameState,
  type CreateGameInput,
} from "#engine/setup/create-game.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type { UndoBarrierReason } from "#engine/types/ledger.ts";
import type { CanonicalGameState } from "#engine/types/state.ts";

export type LedgerCommandRecord = {
  readonly seq: number;
  readonly command: ScytheCommand;
  readonly undoBarrier: UndoBarrierReason | null;
};

export function replayCommands(
  initialInput: CreateGameInput,
  records: readonly LedgerCommandRecord[],
  targetSeq?: number,
): CanonicalGameState {
  let state = createInitialGameState(initialInput);
  for (const rec of records) {
    if (targetSeq !== undefined && rec.seq > targetSeq) {
      break;
    }
    const res = applyCommand(state, rec.command);
    state = res.nextState;
  }
  return state;
}

export function computeUndoTargetSeq(
  state: CanonicalGameState,
  activeRecords: readonly LedgerCommandRecord[],
  mode: "step" | "turn" = "step",
): number {
  if (state.phase !== "playing") {
    throw new Error("Undo is only available during active play");
  }
  if (mode === "step") {
    if (state.seq <= state.turn.lastUndoBarrierSeq) {
      const reason =
        state.turn.undoBlockedReason ?? "Nothing to undo since turn start";
      throw new Error(`Undo blocked: ${reason}`);
    }
    const latest = activeRecords.find((rec) => rec.seq === state.seq);
    if (latest !== undefined && latest.undoBarrier !== null) {
      throw new Error(`Undo blocked by barrier ${latest.undoBarrier}`);
    }
    return state.seq - 1;
  }
  if (state.turn.lastUndoBarrierSeq > state.turn.lastTurnStartSeq) {
    throw new Error(
      `Undo blocked: ${state.turn.undoBlockedReason ?? "Barrier crossed this turn"}`,
    );
  }
  if (state.seq <= state.turn.lastTurnStartSeq) {
    throw new Error("Nothing to undo in the current turn");
  }
  for (const rec of activeRecords) {
    if (
      rec.seq > state.turn.lastTurnStartSeq &&
      rec.undoBarrier !== null &&
      rec.undoBarrier !== "TURN_ENDED" &&
      rec.undoBarrier !== "OVERLAP_HANDED_OFF"
    ) {
      throw new Error(`Undo blocked by barrier ${rec.undoBarrier}`);
    }
  }
  return state.turn.lastTurnStartSeq;
}
