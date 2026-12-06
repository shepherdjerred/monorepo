import { GameDialog } from "#client/modals/game-dialog.tsx";
import { useState, type ReactElement } from "react";
import {
  getObjectiveCard,
  objectiveDescription,
} from "#engine/data/objectives.ts";
import { getCombatCardPower } from "#engine/data/combat-cards.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";
import { CardRules, PlayingCard } from "./playing-card.tsx";
import { useAssets } from "#client/app/asset-context.tsx";

export function ObjectivesDrawer({
  open,
  state,
  player,
  actingSeat,
  isMutating,
  onClose,
  onClaim,
}: {
  open: boolean;
  state: ViewerGameState;
  player: ViewerPlayerState;
  actingSeat: number;
  isMutating: boolean;
  onClose: () => void;
  onClaim: (cmd: Extract<ScytheCommand, { type: "CLAIM_OBJECTIVE" }>) => void;
}): ReactElement | null {
  const { manifest } = useAssets();
  const [progressCard, setProgressCard] = useState<number | null>(null);
  if (!open) return null;
  return (
    <GameDialog
      aria-label="Hand"
      className="card-table hand-table"
      onDismiss={onClose}
    >
      <header>
        <h2>{player.displayName}’s hand</h2>
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      </header>
      <div className="card-fan">
        {(player.secretObjectiveIds ?? []).map((id) => {
          const card = getObjectiveCard(id),
            progress = player.secretObjectiveProgress?.[id];
          return (
            <PlayingCard
              key={id}
              cardId={id}
              deck="objective"
              printedRules={state.config.printedCardRules}
              title={card.name}
              actions={
                <>
                  {progress && (
                    <button
                      type="button"
                      aria-pressed={progressCard === id}
                      onClick={() => {
                        setProgressCard(progressCard === id ? null : id);
                      }}
                    >
                      Progress
                    </button>
                  )}
                  {state.viewerSeat === actingSeat &&
                  progress?.claimable === true ? (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={isMutating}
                      onClick={() => {
                        onClaim({
                          type: "CLAIM_OBJECTIVE",
                          seatIndex: actingSeat,
                          objectiveId: id,
                        });
                      }}
                    >
                      Claim objective
                    </button>
                  ) : null}
                </>
              }
            >
              <p key={progressCard === id ? "progress" : "description"}>
                <CardRules
                  text={
                    progressCard === id && progress
                      ? progress.summary
                      : objectiveDescription(
                          id,
                          manifest.cardText?.objectives[String(id)]
                            ?.description,
                          state.config.printedCardRules,
                        )
                  }
                />
              </p>
            </PlayingCard>
          );
        })}
      </div>
      <div className="card-fan compact-card-hand">
        {(player.secretCombatCardIds ?? []).map((id) => (
          <PlayingCard
            compact
            key={id}
            deck="combat"
            cardId={id}
            title={`Combat · ${String(getCombatCardPower(id))} power`}
          />
        ))}
      </div>
      {player.secretObjectiveIds === null ? (
        <p>
          Private hand · {player.objectiveCount} objectives ·{" "}
          {player.combatCardCount} combat cards
        </p>
      ) : null}
      {player.completedObjectiveIds.length > 0 ? (
        <section>
          <h3>Claimed objectives</h3>
          <div className="card-fan">
            {player.completedObjectiveIds.map((id) => (
              <PlayingCard
                key={id}
                compact
                deck="objective"
                printedRules={state.config.printedCardRules}
                cardId={id}
                title={getObjectiveCard(id).name}
              >
                <p>
                  <CardRules
                    text={objectiveDescription(
                      id,
                      manifest.cardText?.objectives[String(id)]?.description,
                      state.config.printedCardRules,
                    )}
                  />
                </p>
              </PlayingCard>
            ))}
          </div>
        </section>
      ) : null}
    </GameDialog>
  );
}
