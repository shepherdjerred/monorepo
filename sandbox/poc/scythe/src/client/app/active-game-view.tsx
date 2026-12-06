import { useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { useScytheAudio } from "#client/app/audio-engine.ts";
import { useUiSelector } from "#client/app/ui-store.ts";
import { TurnUndoControls } from "#client/mat/turn-undo-controls.tsx";
import {
  AiDriverControls,
  type AiDriverState,
} from "#client/app/use-ai-driver.tsx";
import { HexBoard3DCanvas } from "#client/board3d/hex-board-3d-canvas.tsx";
import { FactionBar } from "#client/mat/faction-bar.tsx";
import { FactoryCardPanel } from "#client/mat/factory-card-panel.tsx";
import { MatPiecesProvider } from "#client/mat/mat-pieces.tsx";
import { PlayerMatPanel } from "#client/mat/player-mat-panel.tsx";
import { turnAvailability } from "#client/mat/turn-availability.ts";
import { TurnMedallion } from "#client/mat/turn-medallion.tsx";
import { TurnRecaps } from "#client/mat/turn-recaps.tsx";
import { AuctionModal } from "#client/modals/auction-modal.tsx";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";
import type { LedgerDelta } from "#engine/types/ledger.ts";
import { GameModals } from "#client/app/game-modals.tsx";
import "#client/styles/turn-flow.css";
import "#client/styles/physical-mats.css";
import "#client/styles/turn-medallion.css";
import "#client/styles/tabletop-controls.css";
function resolveSeatAndMode(
  state: ViewerGameState,
  hotseatSeatIndex: number | null,
  isReplayMode: boolean,
) {
  const actingSeat = state.config.hotseatMode
    ? (hotseatSeatIndex ?? state.viewerSeat ?? state.turn.activeSeat)
    : (state.viewerSeat ?? state.turn.activeSeat);
  const isSpectator = !state.config.hotseatMode && state.viewerSeat === null;
  const canControl = !isReplayMode && !isSpectator;
  return { actingSeat, isSpectator, canControl };
}

function GameBanners({
  staleCount,
  actionError,
  onClearError,
}: {
  readonly staleCount: number;
  readonly actionError: string | null;
  readonly onClearError: () => void;
}): ReactElement | null {
  if (staleCount === 0 && actionError === null) {
    return null;
  }
  return (
    <div className="game-banners">
      {staleCount > 0 ? (
        <div className="stale-banner">
          Background sync failed — showing last known board state.
        </div>
      ) : null}
      {actionError === null ? null : (
        <div
          role="alert"
          className="error-banner"
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "0.5rem",
          }}
        >
          <span>{actionError}</span>
          <button type="button" className="btn btn-sm" onClick={onClearError}>
            Dismiss
          </button>
        </div>
      )}
    </div>
  );
}

function useInterruptSfx(
  displayState: ViewerGameState,
  actionError: string | null,
  triggerSfx: (key: string) => void,
): void {
  const prevRef = useRef({
    combat: false,
    encounter: false,
    factory: false,
    err: false,
  });
  useLayoutEffect(() => {
    const prev = prevRef.current;
    const hasCombat = displayState.turn.activeCombat !== null;
    const hasEncounter = displayState.turn.pendingEncounter !== null;
    const hasFactory = displayState.turn.pendingFactoryClaim;
    const hasErr = actionError !== null;
    if (hasCombat && !prev.combat) {
      triggerSfx("sfx_combat_fight");
    }
    if (!hasCombat && prev.combat) {
      triggerSfx("sfx_combat_result");
    }
    if (hasEncounter && !prev.encounter) {
      triggerSfx("sfx_encounter_show");
    }
    if (hasFactory && !prev.factory) {
      triggerSfx("sfx_factory_appear");
    }
    if (hasErr && !prev.err) {
      triggerSfx("sfx_alert");
    }
    prevRef.current = {
      combat: hasCombat,
      encounter: hasEncounter,
      factory: hasFactory,
      err: hasErr,
    };
  }, [
    displayState.turn.activeCombat,
    displayState.turn.pendingEncounter,
    displayState.turn.pendingFactoryClaim,
    actionError,
    triggerSfx,
  ]);
}

function ActiveBoardWorkspace({
  gameId,
  state,
  actingSeat,
  player,
  cameraSettingsHost,
  onUndo,
  canControl,
  isReplayMode,
  isMutating,
  onCommand,
  onSwitchColumn,
  onPlaySfx,
}: {
  readonly gameId: string;
  readonly state: ViewerGameState;
  readonly actingSeat: number;
  readonly player: ViewerPlayerState | undefined;
  readonly cameraSettingsHost: HTMLElement | null;
  readonly onUndo: (mode: "step" | "turn") => void;
  readonly canControl: boolean;
  readonly isReplayMode: boolean;
  readonly isMutating: boolean;
  readonly onCommand: (cmd: ScytheCommand) => void;
  readonly onSwitchColumn: (next: 0 | 1 | 2 | 3) => void;
  readonly onPlaySfx: (key: string) => void;
}): ReactElement {
  const boardProps = {
    state,
    activeSeat: actingSeat,
    canAct: canControl && state.phase === "playing",
    isMutating,
  };
  const flags = turnAvailability(state, actingSeat, canControl);
  return (
    <>
      <main className="board-stage">
        <div className="board-stage-canvas">
          <HexBoard3DCanvas
            {...boardProps}
            cameraSettingsHost={cameraSettingsHost}
            onPlaySfx={onPlaySfx}
          />
        </div>
      </main>
      {player !== undefined && (
        <div className="mat-dock">
          <PlayerMatPanel
            state={state}
            player={player}
            flags={flags}
            isMutating={isMutating || !canControl}
            onCommand={onCommand}
            onSwitchColumn={onSwitchColumn}
          />
          <FactoryCardPanel
            state={state}
            player={player}
            isActingTurn={flags.canActiveAct}
            isMutating={isMutating || !canControl}
            onSelectFactorySection={() => {
              onCommand({
                type: "CHOOSE_SECTION",
                seatIndex: actingSeat,
                sectionIndex: "factory",
              });
            }}
            onExecuteFactoryTop={onCommand}
            onExecuteFactoryBottom={onCommand}
          />
        </div>
      )}
      {state.phase !== "auction" && (
        <aside className="board-turn-corner" aria-label="Turn controls">
          <TurnRecaps gameId={gameId} state={state} replay={isReplayMode} />
          <TurnUndoControls
            state={state}
            seat={actingSeat}
            flags={flags}
            isMutating={isMutating}
            onUndo={onUndo}
          />
          <TurnMedallion
            state={state}
            seat={actingSeat}
            flags={flags}
            isReplayMode={isReplayMode}
            isMutating={isMutating}
            onCommand={onCommand}
            onPlaySfx={onPlaySfx}
          />
        </aside>
      )}
    </>
  );
}

export type TurnReceipt = {
  readonly seq: number;
  readonly seat: number;
  readonly deltas: readonly LedgerDelta[];
};

export function ActiveGameView({
  gameId,
  receipt,
  liveView,
  displayState,
  isReplayMode,
  syncStatus,
  staleCount,
  actionError,
  aiDriver,
  onClearError,
  onSwitchHotseatSeat,
  onDispatch,
  onUndo,
  onSwitchColumn,
  isMutating,
}: {
  readonly gameId: string;
  readonly receipt: TurnReceipt | null;
  readonly liveView: ViewerGameState;
  readonly displayState: ViewerGameState;
  readonly isReplayMode: boolean;
  readonly syncStatus: "idle" | "connecting" | "connected" | "error";
  readonly staleCount: number;
  readonly actionError: string | null;
  readonly aiDriver: AiDriverState;
  readonly onClearError: () => void;
  readonly onSwitchHotseatSeat: (seatIndex: number | null) => void;
  readonly onDispatch: (command: ScytheCommand) => void;
  readonly onUndo: (seatIndex: number, mode: "step" | "turn") => void;
  readonly onSwitchColumn: (
    seatIndex: number,
    nextSection: 0 | 1 | 2 | 3,
  ) => void;
  readonly isMutating: boolean;
}): ReactElement {
  const { triggerSfx } = useScytheAudio(isReplayMode ? null : displayState);
  const hotseatSeatIndex = useUiSelector((s) => s.context.hotseatSeatIndex);
  const [cameraSettingsHost, setCameraSettingsHost] =
    useState<HTMLDivElement | null>(null);
  const [gameOverDismissed, setGameOverDismissed] = useState(false);
  const { actingSeat, isSpectator, canControl } = resolveSeatAndMode(
    displayState,
    hotseatSeatIndex,
    isReplayMode,
  );
  const actingPlayer =
    displayState.players[actingSeat] ??
    displayState.players[displayState.turn.activeSeat] ??
    displayState.players[0];
  useInterruptSfx(displayState, actionError, triggerSfx);
  const shellRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const shell = shellRef.current;
    const bar = shell?.querySelector(".faction-bar");
    if (shell === null || bar === null || bar === undefined) return;
    const syncTop = (): void => {
      const topOffset = Math.ceil(bar.getBoundingClientRect().bottom + 8);
      shell.style.setProperty("--scythe-hud-top", `${String(topOffset)}px`);
    };
    syncTop();
    if (typeof ResizeObserver === "undefined") return;
    let raf = 0;
    const obs = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(syncTop);
    });
    obs.observe(bar);
    return () => {
      cancelAnimationFrame(raf);
      obs.disconnect();
    };
  }, [
    displayState.players.length,
    displayState.turn.canUndoStep,
    displayState.turn.canUndoTurn,
    displayState.turn.lastUndoableActionLabel,
  ]);

  return (
    <MatPiecesProvider
      key={[gameId, actingSeat, String(isReplayMode)].join("-")}
    >
      <div ref={shellRef} className="game-shell" data-left-panel="collapsed">
        <FactionBar
          state={displayState}
          actingSeat={actingSeat}
          syncStatus={syncStatus}
          receipt={
            !isReplayMode &&
            receipt?.seat === actingSeat &&
            displayState.seq >= receipt.seq
              ? receipt
              : null
          }
          isReplayMode={isReplayMode}
          onSwitchHotseatSeat={onSwitchHotseatSeat}
          setCameraSettingsHost={setCameraSettingsHost}
          onShowFinalScores={() => {
            setGameOverDismissed(false);
          }}
        />
        <GameBanners
          staleCount={staleCount}
          actionError={actionError}
          onClearError={onClearError}
        />
        {aiDriver.activeAiPlayer !== null && (
          <details className="turn-ai-options">
            <summary>AI playback</summary>
            <AiDriverControls driver={aiDriver} />
          </details>
        )}
        <ActiveBoardWorkspace
          gameId={gameId}
          state={displayState}
          actingSeat={actingSeat}
          player={displayState.phase === "auction" ? undefined : actingPlayer}
          cameraSettingsHost={cameraSettingsHost}
          onUndo={(mode) => {
            onUndo(actingSeat, mode);
          }}
          canControl={canControl && displayState.phase !== "auction"}
          isReplayMode={isReplayMode}
          isMutating={isMutating}
          onCommand={onDispatch}
          onPlaySfx={triggerSfx}
          onSwitchColumn={(next) => {
            onSwitchColumn(actingSeat, next);
          }}
        />
        {displayState.phase === "auction" && !isReplayMode && (
          <AuctionModal
            key={displayState.auction?.currentBidderSeat}
            state={displayState}
            actingSeat={actingSeat}
            isMutating={isMutating || !canControl}
            onPlaceBid={onDispatch}
          />
        )}
        <GameModals
          gameId={gameId}
          displayState={displayState}
          liveSeq={liveView.seq}
          actingSeat={actingSeat}
          actingPlayer={actingPlayer}
          isReplayMode={isReplayMode}
          isSpectator={isSpectator}
          isMutating={isMutating}
          gameOverDismissed={gameOverDismissed}
          onDismissGameOver={() => {
            setGameOverDismissed(true);
          }}
          onSwitchHotseatSeat={onSwitchHotseatSeat}
          onDispatch={onDispatch}
        />
      </div>
    </MatPiecesProvider>
  );
}
