import { createPortal } from "react-dom";
import { useState, type ReactElement } from "react";
import { GameDialog, ResumeDecision } from "./game-dialog.tsx";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";
import type { CostExpr, EffectExpr } from "#engine/types/effects.ts";
import type { EffectChoiceInput } from "#engine/types/commands.ts";
import { useCardDraft } from "./use-card-draft.ts";
import { DraftFields } from "./card-draft-fields.tsx";
import { CardRules, PlayingCard } from "./playing-card.tsx";
type Payment = {
  paidResourceIds: string[];
  paidCombatCardIds: number[];
  choices: EffectChoiceInput;
};
export function CardEffectDraft({
  cardId,
  title,
  label,
  cost,
  effect,
  state,
  player,
  isMutating,
  onPlay,
  onBack,
}: {
  cardId: number;
  title: string;
  label: string;
  effect: EffectExpr;
  cost: CostExpr;
  state: ViewerGameState;
  player: ViewerPlayerState;
  isMutating: boolean;
  onPlay: (payment: Payment) => void;
  onBack: () => void;
}): ReactElement {
  const [suspended, setSuspended] = useState(false);
  const draft = useCardDraft({
    state,
    player,
    effect,
    cost,
    isMutating: isMutating || suspended,
  });
  const viewBoard = () => {
    setSuspended(true);
  };
  return createPortal(
    <>
      <GameDialog
        className={
          draft.docked ? "card-game-overlay docked" : "card-table effect-dialog"
        }
        visible={!suspended}
        modal={!draft.docked}
        aria-label={title}
        onDismiss={viewBoard}
      >
        <PlayingCard
          deck="factory"
          cardId={cardId}
          title={title}
          compact={draft.docked}
        >
          <p>
            <CardRules text={label} />
          </p>
          <DraftFields
            state={state}
            player={player}
            draft={draft}
            suspended={suspended}
          />
          <button
            type="button"
            disabled={!draft.ready || isMutating}
            className="btn btn-primary"
            onClick={() => {
              onPlay(draft.payment);
            }}
          >
            Play card
          </button>
          <div className="field-picks">
            {draft.initialTask && (
              <button
                type="button"
                onClick={() => {
                  draft.setDocked(!draft.docked);
                }}
              >
                {draft.docked ? "Raise card" : "Lower card"}
              </button>
            )}
            <button type="button" onClick={onBack}>
              Back
            </button>
            <button type="button" onClick={viewBoard}>
              View board
            </button>
          </div>
        </PlayingCard>
      </GameDialog>
      {suspended && (
        <ResumeDecision
          label="Resume factory card"
          onResume={() => {
            setSuspended(false);
          }}
        />
      )}
    </>,
    document.body,
  );
}
