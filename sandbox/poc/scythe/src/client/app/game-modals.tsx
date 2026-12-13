import { type ReactElement } from "react";
import { uiStore, useUiSelector } from "#client/app/ui-store.ts";
import { ActionLogPanel } from "#client/modals/action-log-panel.tsx";
import { ScoreModal } from "#client/modals/score-modal.tsx";
import { CombatModal } from "#client/modals/combat-modal.tsx";
import { EncounterModal } from "#client/modals/encounter-modal.tsx";
import { FactoryDraftModal } from "#client/modals/factory-draft-modal.tsx";
import { GameOverModal } from "#client/modals/game-over-modal.tsx";
import { ObjectivesDrawer } from "#client/modals/objectives-drawer.tsx";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";
function closeDrawer(): void {
  uiStore.trigger.setDrawer({ drawer: "none" });
}

export function GameModals({
  gameId,
  displayState,
  liveSeq,
  actingSeat,
  actingPlayer,
  isReplayMode,
  isSpectator,
  isMutating,
  gameOverDismissed,
  onDismissGameOver,
  onSwitchHotseatSeat,
  onDispatch,
}: {
  readonly gameId: string;
  readonly displayState: ViewerGameState;
  readonly liveSeq: number;
  readonly actingSeat: number;
  readonly actingPlayer: ViewerPlayerState | undefined;
  readonly isReplayMode: boolean;
  readonly isSpectator: boolean;
  readonly isMutating: boolean;
  readonly gameOverDismissed: boolean;
  readonly onDismissGameOver: () => void;
  readonly onSwitchHotseatSeat: (seat: number | null) => void;
  readonly onDispatch: (command: ScytheCommand) => void;
}): ReactElement {
  const activeDrawer = useUiSelector((s) => s.context.activeDrawer);
  const blocked = isMutating || isSpectator;
  return (
    <>
      {isReplayMode ? null : (
        <>
          <CombatModal
            state={displayState}
            actingSeat={actingSeat}
            isMutating={blocked}
            onSwitchHotseatSeat={(seat) => {
              onSwitchHotseatSeat(seat);
            }}
            onCommand={onDispatch}
          />
          <EncounterModal
            state={displayState}
            actingSeat={actingSeat}
            isMutating={blocked}
            onResolve={onDispatch}
          />
          <FactoryDraftModal
            state={displayState}
            actingSeat={actingSeat}
            isMutating={blocked}
            onClaim={onDispatch}
          />
          <GameOverModal
            state={displayState}
            open={displayState.phase === "game_over" && !gameOverDismissed}
            onClose={onDismissGameOver}
          />
        </>
      )}
      {actingPlayer === undefined ? null : (
        <ObjectivesDrawer
          open={activeDrawer === "objectives"}
          state={displayState}
          player={actingPlayer}
          actingSeat={actingSeat}
          isMutating={blocked || isReplayMode}
          onClose={closeDrawer}
          onClaim={onDispatch}
        />
      )}
      <ActionLogPanel
        open={activeDrawer === "log"}
        gameId={gameId}
        liveSeq={liveSeq}
        onClose={closeDrawer}
      />
      {activeDrawer === "score" && (
        <ScoreModal state={displayState} onClose={closeDrawer} />
      )}
    </>
  );
}
