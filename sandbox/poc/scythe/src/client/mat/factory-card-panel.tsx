import { moveStepCommand } from "#engine/types/commands.ts";
import { useState, type ReactElement } from "react";
import { useBoardMoveMode } from "#client/app/board-interaction.ts";
import { uiStore, useUiSelector } from "#client/app/ui-store.ts";
import { CardEffectDraft } from "#client/modals/card-effect-draft.tsx";
import { CardRules, PlayingCard } from "#client/modals/playing-card.tsx";
import { getFactoryCard } from "#engine/data/factory-cards.ts";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";

type Props = {
  state: ViewerGameState;
  player: ViewerPlayerState;
  isActingTurn: boolean;
  isMutating: boolean;
  onSelectFactorySection: () => void;
  onExecuteFactoryTop: (
    cmd: Extract<ScytheCommand, { type: "TOP_FACTORY" }>,
  ) => void;
  onExecuteFactoryBottom: (
    cmd: Extract<ScytheCommand, { type: "BOTTOM_FACTORY_MOVE" }>,
  ) => void;
};
function canSelectFactory(
  props: Pick<Props, "isActingTurn" | "player" | "state">,
) {
  return (
    props.isActingTurn &&
    props.state.turn.selectedSectionIndex === null &&
    (props.player.faction === "rusviet" || props.player.lastSectionIndex !== -1)
  );
}
function FactoryActions({
  state,
  player,
  isActingTurn,
  isMutating,
  onSelectFactorySection,
  onExecuteFactoryTop,
  onExecuteFactoryBottom,
  cardId,
}: Props & { cardId: number }): ReactElement {
  const card = getFactoryCard(cardId);
  const [reading, setReading] = useState(false);
  const selected =
    isActingTurn && state.turn.selectedSectionIndex === "factory";
  const moving =
    selected &&
    state.turn.topRowCompleted &&
    !state.turn.bottomRowCompleted &&
    !state.turn.activeCombat &&
    state.turn.pendingCombats.length === 0 &&
    !state.turn.pendingEncounter &&
    !state.turn.pendingFactoryClaim;
  const step = useUiSelector((s) => s.context.pendingMoveSteps[0]);
  useBoardMoveMode(moving && !isMutating);
  const choose = canSelectFactory({ state, player, isActingTurn });
  return (
    <section className="factory-player-card">
      <PlayingCard
        deck="factory"
        cardId={cardId}
        title={`Factory ${String(cardId)}`}
        compact
      >
        <p>
          <CardRules text={card.label} />
        </p>
        {choose ? (
          <button
            className="btn"
            type="button"
            disabled={isMutating}
            onClick={onSelectFactorySection}
          >
            Play factory column
          </button>
        ) : null}
        {selected && !reading && !state.turn.topRowCompleted ? (
          <button
            className="btn"
            type="button"
            disabled={isMutating}
            onClick={() => {
              setReading(true);
            }}
          >
            Use factory card
          </button>
        ) : null}
        {moving ? (
          <>
            <small>Move one unit up to two territories.</small>
            <button
              type="button"
              className="btn"
              disabled={!step || isMutating}
              onClick={() => {
                if (step)
                  onExecuteFactoryBottom({
                    type: "BOTTOM_FACTORY_MOVE",
                    seatIndex: player.seatIndex,
                    ...moveStepCommand(step),
                  });
              }}
            >
              Confirm move
            </button>
            {step ? (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  uiStore.trigger.clearMoveDraft();
                }}
              >
                Clear route
              </button>
            ) : null}
          </>
        ) : null}
      </PlayingCard>
      {reading && selected && !state.turn.topRowCompleted ? (
        <CardEffectDraft
          cardId={cardId}
          title={`Factory ${String(cardId)}`}
          label={card.label}
          cost={card.cost}
          effect={card.effect}
          state={state}
          player={player}
          isMutating={isMutating}
          onBack={() => {
            setReading(false);
          }}
          onPlay={(payment) => {
            onExecuteFactoryTop({
              type: "TOP_FACTORY",
              seatIndex: player.seatIndex,
              ...payment,
            });
          }}
        />
      ) : null}
    </section>
  );
}
export function FactoryCardPanel(props: Props): ReactElement | null {
  const id = props.player.factoryCardId;
  return id === null ? null : (
    <FactoryActions
      key={`${String(props.player.seatIndex)}-${String(id)}-${String(props.state.turn.selectedSectionIndex)}`}
      cardId={id}
      {...props}
    />
  );
}
