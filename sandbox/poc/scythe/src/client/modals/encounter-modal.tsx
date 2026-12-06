import { useId, useLayoutEffect, useState, type ReactElement } from "react";
import { Compass } from "lucide-react";
import {
  encounterEffectText,
  getEncounterCard,
} from "#engine/data/encounters.ts";
import { canAffordCost } from "#engine/rules/effects.ts";
import { toBoardStateForMovement } from "#client/board/board-state.ts";
import { useAssets } from "#client/app/asset-context.tsx";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";
import type { EncounterOptionDef } from "#engine/types/effects.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import { GameDialog, ResumeDecision } from "./game-dialog.tsx";
import { DraftFields } from "./card-draft-fields.tsx";
import { useCardDraft } from "./use-card-draft.ts";
import { CardRules, PlayingCard } from "./playing-card.tsx";

type Props = {
  state: ViewerGameState;
  actingSeat: number;
  isMutating: boolean;
  onResolve: (
    cmd: Extract<
      ScytheCommand,
      { type: "RESOLVE_ENCOUNTER" | "FINISH_ENCOUNTER" }
    >,
  ) => void;
};
function SelectionControls({
  option,
  state,
  player,
  isMutating,
  suspended,
  onDock,
  onResolve,
}: {
  option: EncounterOptionDef;
  state: ViewerGameState;
  player: ViewerPlayerState;
  isMutating: boolean;
  suspended: boolean;
  onDock: (value: boolean) => void;
  onResolve: Props["onResolve"];
}) {
  const draft = useCardDraft({
    state,
    player,
    effect: option.effect,
    cost: option.cost,
    isMutating: isMutating || suspended,
  });
  useLayoutEffect(() => {
    onDock(draft.docked);
  }, [onDock, draft.docked]);
  return (
    <>
      <DraftFields
        state={state}
        player={player}
        draft={draft}
        suspended={suspended}
      />
      <button
        type="button"
        className="btn btn-primary encounter-confirm"
        disabled={!draft.ready || isMutating}
        onClick={() => {
          onResolve({
            type: "RESOLVE_ENCOUNTER",
            seatIndex: player.seatIndex,
            optionIndex: option.optionIndex,
            ...draft.payment,
            finishPolaniaEncounter: player.faction !== "polania",
          });
        }}
      >
        Confirm choice
      </button>
    </>
  );
}
function EncounterFace({
  state,
  actingSeat,
  isMutating,
  onResolve,
}: Props): ReactElement | null {
  const group = useId();
  const [selected, setSelected] = useState<
    EncounterOptionDef["optionIndex"] | null
  >(null);
  const [suspended, setSuspended] = useState(false);
  const [docked, setDocked] = useState(false);
  const { manifest } = useAssets();
  const pending = state.turn.pendingEncounter,
    player = state.players[actingSeat];
  if (
    !pending ||
    !player ||
    state.viewerSeat !== actingSeat ||
    state.turn.activeSeat !== actingSeat
  )
    return null;
  const card = getEncounterCard(pending.cardId, state.config.printedCardRules),
    copy = manifest.cardText?.encounters[String(card.id)];
  const board = toBoardStateForMovement(state);
  const canFinish =
    player.faction === "polania" && pending.chosenOptions.length === 1;
  const viewBoard = () => {
    setSuspended(true);
  };
  return (
    <>
      <GameDialog
        className={
          docked
            ? "card-game-overlay docked encounter-docked"
            : "card-table encounter-table"
        }
        aria-label={card.title}
        visible={!suspended}
        modal={!docked}
        onDismiss={viewBoard}
      >
        <PlayingCard
          deck="encounter"
          printedRules={state.config.printedCardRules}
          title={card.title}
          cardId={card.id}
          compact={docked}
        >
          <fieldset className="encounter-choices">
            <legend className="visually-hidden">
              {canFinish
                ? "Choose a second option or finish the encounter"
                : "Choose an encounter option"}
            </legend>
            {card.options.map((choice) => {
              const index = choice.optionIndex,
                text = copy?.[index],
                id = group + "-" + String(index),
                played = pending.chosenOptions.includes(index);
              const disabled =
                isMutating ||
                played ||
                !canAffordCost(board, actingSeat, choice.cost);
              return (
                <div key={index} className="encounter-row">
                  <input
                    aria-labelledby={id}
                    type="radio"
                    name={group}
                    value={index}
                    disabled={disabled}
                    checked={selected === index}
                    onChange={() => {
                      setSelected(index);
                    }}
                  />
                  <div className="encounter-prose" id={id}>
                    <Compass
                      className="encounter-compass"
                      size={16}
                      aria-hidden="true"
                    />
                    {text && (
                      <span className="encounter-flavor">{text.flavor}</span>
                    )}
                    <CardRules
                      text={encounterEffectText(
                        card.id,
                        choice,
                        text?.effect,
                        state.config.printedCardRules,
                      )}
                    />
                    {played && <small> · Taken</small>}
                  </div>
                </div>
              );
            })}
          </fieldset>
        </PlayingCard>
        {(selected !== null || canFinish) && (
          <div className="encounter-controls">
            {canFinish && <span>Choose a second option or finish.</span>}
            {selected !== null && (
              <SelectionControls
                key={selected}
                option={card.options[selected]}
                state={state}
                player={player}
                isMutating={isMutating}
                suspended={suspended}
                onDock={setDocked}
                onResolve={onResolve}
              />
            )}
            {canFinish && (
              <button
                className="btn"
                type="button"
                disabled={isMutating}
                onClick={() => {
                  onResolve({
                    type: "FINISH_ENCOUNTER",
                    seatIndex: actingSeat,
                  });
                }}
              >
                Finish encounter
              </button>
            )}
          </div>
        )}
      </GameDialog>
      {suspended && (
        <ResumeDecision
          label="Resume encounter"
          onResume={() => {
            setSuspended(false);
          }}
        />
      )}
    </>
  );
}
export function EncounterModal(props: Props): ReactElement | null {
  const pending = props.state.turn.pendingEncounter;
  return pending ? (
    <EncounterFace
      key={`${String(pending.cardId)}-${String(pending.chosenOptions.length)}-${String(props.actingSeat)}`}
      {...props}
    />
  ) : null;
}
