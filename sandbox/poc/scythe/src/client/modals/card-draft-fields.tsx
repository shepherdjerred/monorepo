import type { ReactElement } from "react";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";
import { CardEffectOptions } from "./card-effect-options.tsx";
import { CombatCardChoice } from "./playing-card.tsx";
import type { useCardDraft } from "./use-card-draft.ts";
function PayCombatCards({
  cardCost,
  cards,
  effectiveCards,
  setCards,
}: {
  cardCost: number;
  cards: readonly number[];
  effectiveCards: readonly number[];
  setCards: (cards: readonly number[]) => void;
}): ReactElement {
  return (
    <fieldset>
      <legend>Pay {cardCost} combat card</legend>
      <div className="combat-hand">
        {cards.map((id) => (
          <CombatCardChoice
            key={id}
            id={id}
            selected={effectiveCards.includes(id)}
            onChoose={() => {
              setCards(
                effectiveCards.includes(id)
                  ? effectiveCards.filter((c) => c !== id)
                  : [
                      ...effectiveCards.slice(
                        Math.max(0, effectiveCards.length - cardCost + 1),
                      ),
                      id,
                    ],
              );
            }}
          />
        ))}
      </div>
    </fieldset>
  );
}

export function DraftFields({
  state,
  player,
  draft,
  suspended,
}: {
  state: ViewerGameState;
  player: ViewerPlayerState;
  draft: ReturnType<typeof useCardDraft>;
  suspended: boolean;
}): ReactElement {
  const {
    effects,
    resourceCost,
    cardCost,
    placement,
    produce,
    docked,
    chooseTask,
    task,
    resourceType,
    setResourceType,
    supply,
    effectivePaid,
    effectiveCards,
    setCards,
    choices,
    setChoices,
    selectedPlace,
    selectedProduce,
  } = draft;
  return (
    <>
      {" "}
      {resourceCost ? (
        <div>
          <button
            type="button"
            className="card-option"
            aria-pressed={task === "pay" && docked}
            onClick={() => {
              chooseTask("pay");
            }}
          >
            Pay {effectivePaid.length}/{resourceCost.amount}{" "}
            {resourceCost.resourceType === "any"
              ? "resources"
              : resourceCost.resourceType}
          </button>
          {resourceCost.resourceType === "any" ? (
            <div className="field-picks">
              {[...new Set(supply.map((r) => r.type))].map((type) => (
                <button
                  type="button"
                  key={type}
                  aria-pressed={type === resourceType}
                  onClick={() => {
                    setResourceType(type);
                    chooseTask("pay");
                  }}
                >
                  {type}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      {cardCost > 0 && (
        <PayCombatCards
          cardCost={cardCost}
          cards={player.secretCombatCardIds ?? []}
          effectiveCards={effectiveCards}
          setCards={setCards}
        />
      )}
      <CardEffectOptions
        matActive={docked && !suspended}
        state={state}
        player={player}
        effects={effects}
        choices={choices}
        onChange={setChoices}
        onRequestMat={() => {
          chooseTask(null);
        }}
      />
      {placement ? (
        <button
          type="button"
          className="card-option"
          onClick={() => {
            chooseTask("place");
          }}
        >
          {selectedPlace.length > 0
            ? "Change placement"
            : "Choose placement on board"}
        </button>
      ) : null}
      {produce ? (
        <button
          type="button"
          className="card-option"
          onClick={() => {
            chooseTask("produce");
          }}
        >
          Produce · {selectedProduce.length}/{produce.maxHexes} territories
        </button>
      ) : null}
    </>
  );
}
