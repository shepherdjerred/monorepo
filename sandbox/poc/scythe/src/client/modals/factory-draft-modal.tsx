import { DecisionDialog } from "#client/modals/game-dialog.tsx";
import { type ReactElement } from "react";
import { getFactoryCard } from "#engine/data/factory-cards.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";
import { CardRules, PlayingCard } from "./playing-card.tsx";

export function FactoryDraftModal({
  state,
  actingSeat,
  isMutating,
  onClaim,
}: {
  state: ViewerGameState;
  actingSeat: number;
  isMutating: boolean;
  onClaim: (
    cmd: Extract<ScytheCommand, { type: "CLAIM_FACTORY_CARD" }>,
  ) => void;
}): ReactElement | null {
  const cards = state.turn.availableFactoryIds;
  if (
    cards === null ||
    !state.turn.pendingFactoryClaim ||
    actingSeat !== state.turn.activeSeat
  )
    return null;
  return (
    <DecisionDialog
      className="card-table"
      aria-label="Choose a factory card"
      resumeLabel="Resume factory choice"
    >
      <header>
        <h2>Choose a factory card</h2>
      </header>
      <div className="card-fan">
        {cards.map((id) => (
          <PlayingCard
            key={id}
            deck="factory"
            cardId={id}
            title={`Factory ${String(id)}`}
          >
            <p>
              <CardRules text={getFactoryCard(id).label} />
            </p>
            <small>
              <CardRules text="Then move one unit up to two territories." />
            </small>
            <button
              type="button"
              className="btn btn-primary"
              disabled={isMutating}
              onClick={() => {
                onClaim({
                  type: "CLAIM_FACTORY_CARD",
                  seatIndex: actingSeat,
                  factoryCardId: id,
                });
              }}
            >
              Keep this card
            </button>
          </PlayingCard>
        ))}
      </div>
    </DecisionDialog>
  );
}
