export type UndoBarrierReason =
  | "ENCOUNTER_DRAWN"
  | "COMBAT_CARD_DRAWN"
  | "COMBAT_STARTED"
  | "FACTORY_CARDS_INSPECTED"
  | "OBJECTIVE_CLAIMED"
  | "SIXTH_STAR_PLACED"
  | "TURN_ENDED"
  | "OVERLAP_HANDED_OFF"
  | "AUCTION_ACTION";

export type LedgerDelta = {
  readonly kind:
    | "coin"
    | "power"
    | "popularity"
    | "combat_card"
    | "resource"
    | "unit_move"
    | "unit_spawn"
    | "structure"
    | "upgrade"
    | "enlist"
    | "star"
    | "encounter"
    | "factory"
    | "objective"
    | "combat"
    | "turn";
  readonly seatIndex: number | null;
  readonly description: string;
  readonly amount?: number;
  readonly hexId?: string;
};

export type ApplyResult<TState> = {
  readonly nextState: TState;
  readonly deltas: readonly LedgerDelta[];
  readonly undoBarrier: UndoBarrierReason | null;
};
