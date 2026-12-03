import { useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { Loaded, LoadingBlock } from "#client/app/loaded.tsx";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { RotateCcw } from "lucide-react";
import { useAssets } from "#client/app/asset-context.tsx";
import { useScytheAudio } from "#client/app/audio-engine.ts";
import { queryClient, trpc } from "#client/app/trpc.ts";
import { uiStore, useUiSelector } from "#client/app/ui-store.ts";
import {
  AiDriverControls,
  useAiDriver,
  type AiDriverState,
} from "#client/app/use-ai-driver.tsx";
import { useGameSync } from "#client/app/use-game-sync.ts";
import { HexBoardCanvas } from "#client/board/hex-board-canvas.tsx";
import { HexInspectorBar } from "#client/board/hex-inspector-bar.tsx";
import { HexBoard3DCanvas } from "#client/board3d/hex-board-3d-canvas.tsx";
import { LobbyWaitingRoom } from "#client/lobby/lobby-waiting-room.tsx";
import { FactionBar } from "#client/mat/faction-bar.tsx";
import { FactoryCardPanel } from "#client/mat/factory-card-panel.tsx";
import { PlayerMatPanel } from "#client/mat/player-mat-panel.tsx";
import { ActionLogPanel } from "#client/modals/action-log-panel.tsx";
import { AuctionModal } from "#client/modals/auction-modal.tsx";
import { BoardTracksModal } from "#client/modals/board-tracks-modal.tsx";
import { CombatModal } from "#client/modals/combat-modal.tsx";
import { EncounterModal } from "#client/modals/encounter-modal.tsx";
import { FactoryDraftModal } from "#client/modals/factory-draft-modal.tsx";
import { GameOverModal } from "#client/modals/game-over-modal.tsx";
import { LeftBoardPanel } from "#client/modals/left-board-panel.tsx";
import { ObjectivesDrawer } from "#client/modals/objectives-drawer.tsx";
import { PLAYER_MATS } from "#engine/data/player-mats.ts";
import type { MoveStepInput, ScytheCommand } from "#engine/types/commands.ts";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";
import type { GameSummary } from "#shared/contract.ts";
import { formatHexLabel } from "#shared/hex-labels.ts";

type StatToast = {
  readonly id: number;
  readonly text: string;
  readonly isGain: boolean;
};
type GuidanceButton = { readonly label: string; readonly onClick: () => void };
type GuidanceSpec = {
  readonly title: string;
  readonly detail: string;
  readonly primary: GuidanceButton | null;
  readonly secondary: GuidanceButton | null;
};

function isMoveTopSection(state: ViewerGameState): boolean {
  if (typeof state.turn.selectedSectionIndex !== "number") {
    return false;
  }
  const active = state.players[state.turn.activeSeat];
  if (active === undefined) {
    return false;
  }
  const sec =
    PLAYER_MATS[active.playerMat].sections[state.turn.selectedSectionIndex];
  return sec?.top.action === "move_gain" && !state.turn.topRowCompleted;
}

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
  const hasInterrupt =
    state.turn.activeCombat !== null ||
    state.turn.pendingCombats.length > 0 ||
    state.turn.pendingEncounter !== null ||
    state.turn.pendingFactoryClaim;
  const isMoveModeActive =
    canControl &&
    actingSeat === state.turn.activeSeat &&
    !hasInterrupt &&
    (isMoveTopSection(state) ||
      (state.turn.selectedSectionIndex === "factory" &&
        state.turn.topRowCompleted));
  return { actingSeat, isSpectator, canControl, isMoveModeActive };
}

function closeDrawer(): void {
  uiStore.trigger.setDrawer({ drawer: "none" });
}

function GameBanners({
  staleCount,
  isReplayMode,
  replaySeq,
  actionError,
  onClearError,
}: {
  readonly staleCount: number;
  readonly isReplayMode: boolean;
  readonly replaySeq: number | null;
  readonly actionError: string | null;
  readonly onClearError: () => void;
}): ReactElement | null {
  if (staleCount === 0 && !isReplayMode && actionError === null) {
    return null;
  }
  return (
    <div className="game-banners">
      {staleCount > 0 ? (
        <div className="stale-banner">
          Background sync failed — showing last known board state.
        </div>
      ) : null}
      {isReplayMode ? (
        <div
          className="stale-banner"
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "0.5rem",
          }}
        >
          <span>
            Replay Preview Active — Seq #{String(replaySeq)} (read-only).
          </span>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => {
              uiStore.trigger.setReplaySeq({ seq: null });
            }}
          >
            Return to Live
          </button>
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

function useStatDeltaToasts(
  player: ViewerPlayerState | undefined,
  seq: number,
): readonly StatToast[] {
  const [toasts, setToasts] = useState<readonly StatToast[]>([]);
  const prevRef = useRef<{
    readonly seat: number;
    readonly seq: number;
    readonly coins: number;
    readonly power: number;
    readonly pop: number;
    readonly stars: number;
    readonly cards: number;
  } | null>(null);
  const idRef = useRef(1);

  useLayoutEffect(() => {
    if (player === undefined) {
      return;
    }
    const prev = prevRef.current;
    prevRef.current = {
      seat: player.seatIndex,
      seq,
      coins: player.coins,
      power: player.power,
      pop: player.popularity,
      stars: player.stars.length,
      cards: player.combatCardCount,
    };
    if (prev?.seat !== player.seatIndex || prev.seq === seq) {
      return;
    }
    const deltas: readonly (readonly [string, number])[] = [
      ["Coins", player.coins - prev.coins],
      ["Power", player.power - prev.power],
      ["Popularity", player.popularity - prev.pop],
      ["Stars", player.stars.length - prev.stars],
      ["Combat Cards", player.combatCardCount - prev.cards],
    ];
    const added: StatToast[] = deltas
      .filter(([, d]) => d !== 0)
      .map(([label, d]) => ({
        id: idRef.current++,
        text: `${d > 0 ? "+" : ""}${String(d)} ${label}`,
        isGain: d > 0,
      }));
    if (added.length === 0) {
      return;
    }
    setToasts((cur) => [...cur, ...added].slice(-5));
    const timer = globalThis.setTimeout(() => {
      const ids = new Set(added.map((t) => t.id));
      setToasts((cur) => cur.filter((t) => !ids.has(t.id)));
    }, 3200);
    return () => {
      globalThis.clearTimeout(timer);
    };
  }, [player, seq]);

  return toasts;
}

type GuidanceParams = {
  readonly displayState: ViewerGameState;
  readonly actingSeat: number;
  readonly actingPlayer: ViewerPlayerState | undefined;
  readonly canControl: boolean;
  readonly isReplayMode: boolean;
  readonly isMoveModeActive: boolean;
  readonly pendingMoveSteps: readonly MoveStepInput[];
  readonly boardPickMode: string | null;
  readonly onSwitchHotseatSeat: (seat: number | null) => void;
  readonly onDispatch: (cmd: ScytheCommand) => void;
  readonly onExecuteMove: (steps: readonly MoveStepInput[]) => void;
  readonly onPlaySfx: (key: string) => void;
  readonly onShowFinalScores: () => void;
};

function buildInterruptGuidance(params: GuidanceParams): GuidanceSpec | null {
  const { displayState, isReplayMode, onShowFinalScores } = params;
  const turn = displayState.turn;
  if (isReplayMode) {
    return {
      title: "Replay Preview",
      detail: "Inspecting historical board state.",
      primary: {
        label: "Return to Live",
        onClick: () => {
          uiStore.trigger.setReplaySeq({ seq: null });
        },
      },
      secondary: null,
    };
  }
  if (displayState.phase === "game_over") {
    return {
      title: "Campaign Complete",
      detail: "Review final scores and tiebreakers.",
      primary: { label: "Final Scores", onClick: onShowFinalScores },
      secondary: null,
    };
  }
  if (turn.activeCombat !== null) {
    return {
      title: "Combat Engaged",
      detail: `Resolve combat on ${formatHexLabel(turn.activeCombat.hexId)}.`,
      primary: null,
      secondary: null,
    };
  }
  if (turn.pendingEncounter !== null) {
    return {
      title: "Encounter Card",
      detail: `Choose an encounter option on ${formatHexLabel(turn.pendingEncounter.hexId)}.`,
      primary: null,
      secondary: null,
    };
  }
  return turn.pendingFactoryClaim
    ? {
        title: "Factory Discovery",
        detail: "Draft a Factory card from the deck.",
        primary: null,
        secondary: null,
      }
    : null;
}

function buildTopRowGuidance(params: GuidanceParams): GuidanceSpec {
  const {
    actingSeat,
    isMoveModeActive,
    pendingMoveSteps,
    boardPickMode,
    onDispatch,
    onExecuteMove,
  } = params;
  const skipBtn = {
    label: "Skip Top-Row",
    onClick: () => {
      uiStore.trigger.clearBoardPick();
      onDispatch({ type: "SKIP_TOP_ROW", seatIndex: actingSeat });
    },
  };
  if (isMoveModeActive) {
    const hasSteps = pendingMoveSteps.length > 0;
    return {
      title: "Click Units on Map to Move",
      detail: hasSteps
        ? `${String(pendingMoveSteps.length)} move step(s) staged.`
        : "Select a unit on the board, then click a destination.",
      primary: hasSteps
        ? {
            label: "Commit Move",
            onClick: () => {
              onExecuteMove(pendingMoveSteps);
            },
          }
        : skipBtn,
      secondary: hasSteps ? skipBtn : null,
    };
  }
  return boardPickMode === "produce" || boardPickMode === "trade"
    ? {
        title: "Pick Hexes on Map",
        detail:
          "Click highlighted worker hexes on the board or confirm in your mat.",
        primary: skipBtn,
        secondary: null,
      }
    : {
        title: "Resolve Top-Row",
        detail: "Execute your top-row action or skip to bottom-row.",
        primary: skipBtn,
        secondary: null,
      };
}

function buildBottomGuidance(params: GuidanceParams): GuidanceSpec {
  const { displayState, actingSeat, actingPlayer, onDispatch, onPlaySfx } =
    params;
  const turn = displayState.turn;
  const isPlaying = displayState.phase === "playing";
  const belowFiveStars = (actingPlayer?.stars.length ?? 6) < 5;
  const canOverlap =
    displayState.config.allowSimultaneousOverlap &&
    isPlaying &&
    turn.overlapPriorSeat === null &&
    !turn.bottomRowCompleted &&
    belowFiveStars &&
    turn.selectedSectionIndex !== "factory";
  if (canOverlap) {
    return {
      title: "Overlap Ready — Pass Turn",
      detail:
        "Hand off to next player while finishing bottom-row, or end turn.",
      primary: {
        label: "Hand Off Overlap",
        onClick: () => {
          onPlaySfx("sfx_turn_end");
          onDispatch({ type: "HAND_OFF_OVERLAP", seatIndex: actingSeat });
        },
      },
      secondary: {
        label: "End Turn",
        onClick: () => {
          onPlaySfx("sfx_turn_end");
          onDispatch({ type: "END_TURN", seatIndex: actingSeat });
        },
      },
    };
  }
  if (turn.overlapPriorSeat === null) {
    return {
      title: turn.bottomRowCompleted
        ? "Turn Complete — End Turn"
        : "Bottom-Row or End Turn",
      detail: turn.bottomRowCompleted
        ? "Safe to undo your last step, or click End Turn to pass."
        : "Execute your bottom-row action or end your turn.",
      primary: {
        label: "End Turn",
        onClick: () => {
          onPlaySfx("sfx_turn_end");
          onDispatch({ type: "END_TURN", seatIndex: actingSeat });
        },
      },
      secondary: null,
    };
  }
  return {
    title: "Awaiting Orders",
    detail: "Select an action to advance the campaign.",
    primary: null,
    secondary: null,
  };
}

function buildGuidanceSpec(params: GuidanceParams): GuidanceSpec {
  const interrupt = buildInterruptGuidance(params);
  if (interrupt !== null) {
    return interrupt;
  }
  const {
    displayState,
    actingSeat,
    canControl,
    onSwitchHotseatSeat,
    onDispatch,
    onPlaySfx,
  } = params;
  const turn = displayState.turn;
  if (
    canControl &&
    actingSeat === turn.overlapPriorSeat &&
    !turn.overlapPriorBottomDone
  ) {
    return {
      title: "Overlap Bottom-Row",
      detail: "Execute bottom-row action or close overlap.",
      primary: {
        label: "Skip Bottom & Close",
        onClick: () => {
          onPlaySfx("sfx_turn_end");
          onDispatch({ type: "END_TURN", seatIndex: actingSeat });
        },
      },
      secondary: null,
    };
  }
  if (!canControl || actingSeat !== turn.activeSeat) {
    const activeName =
      displayState.players[turn.activeSeat]?.displayName ?? "Opponent";
    const primary = displayState.config.hotseatMode
      ? {
          label: "Switch to Active",
          onClick: () => {
            onSwitchHotseatSeat(turn.activeSeat);
          },
        }
      : null;
    return {
      title: `Waiting: ${activeName}`,
      detail: displayState.config.hotseatMode
        ? "Switch hotseat control to the active player."
        : "Opponent is taking their turn.",
      primary,
      secondary: null,
    };
  }
  if (turn.selectedSectionIndex === null) {
    return {
      title: "Choose Mat Column",
      detail: "Pick a section column on your Player Mat.",
      primary: null,
      secondary: null,
    };
  }
  return turn.topRowCompleted
    ? buildBottomGuidance(params)
    : buildTopRowGuidance(params);
}

function CivNextActionPill(props: {
  readonly displayState: ViewerGameState;
  readonly actingSeat: number;
  readonly actingPlayer: ViewerPlayerState | undefined;
  readonly canControl: boolean;
  readonly isReplayMode: boolean;
  readonly isMoveModeActive: boolean;
  readonly isMutating: boolean;
  readonly aiDriver: AiDriverState;
  readonly onSwitchHotseatSeat: (seat: number | null) => void;
  readonly onDispatch: (cmd: ScytheCommand) => void;
  readonly onUndo: (mode: "step" | "turn") => void;
  readonly onExecuteMove: (steps: readonly MoveStepInput[]) => void;
  readonly onPlaySfx: (key: string) => void;
  readonly onShowFinalScores: () => void;
}): ReactElement {
  const pendingMoveSteps = useUiSelector((s) => s.context.pendingMoveSteps);
  const boardPickMode = useUiSelector((s) => s.context.boardPickMode);
  const spec = buildGuidanceSpec({ ...props, pendingMoveSteps, boardPickMode });
  const showUndo = props.canControl && props.displayState.turn.canUndoStep;
  const undoLabel = props.displayState.turn.lastUndoableActionLabel ?? "Step";

  return (
    <aside className="civ-next-action-pill" aria-label="Next action guidance">
      <span className="civ-next-action-kicker">Turn Guidance</span>
      <strong style={{ fontSize: "0.94rem", color: "var(--text-primary)" }}>
        {spec.title}
      </strong>
      <span
        style={{
          fontSize: "0.75rem",
          color: "var(--text-secondary)",
          lineHeight: 1.35,
        }}
      >
        {spec.detail}
      </span>
      <AiDriverControls driver={props.aiDriver} />
      {showUndo || spec.primary !== null || spec.secondary !== null ? (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "0.4rem",
            marginTop: "0.1rem",
          }}
        >
          {spec.primary === null ? null : (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={props.isMutating}
              onClick={spec.primary.onClick}
            >
              {spec.primary.label}
            </button>
          )}
          {spec.secondary === null ? null : (
            <button
              type="button"
              className="btn btn-sm"
              disabled={props.isMutating}
              onClick={spec.secondary.onClick}
            >
              {spec.secondary.label}
            </button>
          )}
          {showUndo ? (
            <button
              type="button"
              className="btn btn-sm"
              disabled={props.isMutating}
              onClick={() => {
                props.onUndo("step");
              }}
            >
              <RotateCcw size={12} /> Undo {undoLabel}
            </button>
          ) : null}
        </div>
      ) : null}
    </aside>
  );
}

function GameModals({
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
      <BoardTracksModal
        open={activeDrawer === "tracks"}
        state={displayState}
        actingSeat={actingSeat}
        onClose={closeDrawer}
      />
    </>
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

function useUndoShortcut(enabled: boolean, onUndoStep: () => void): void {
  useLayoutEffect(() => {
    if (!enabled) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        event.shiftKey ||
        event.altKey ||
        (!event.metaKey && !event.ctrlKey) ||
        event.key.toLowerCase() !== "z"
      ) {
        return;
      }
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      onUndoStep();
    };
    globalThis.addEventListener("keydown", onKeyDown);
    return () => {
      globalThis.removeEventListener("keydown", onKeyDown);
    };
  }, [enabled, onUndoStep]);
}

function ActiveBoardWorkspace({
  displayState,
  actingSeat,
  actingPlayer,
  use3dBoard,
  showInspector,
  canControl,
  isReplayMode,
  isMoveModeActive,
  isMutating,
  hasModalOpen,
  aiDriver,
  triggerSfx,
  onSwitchHotseatSeat,
  onDispatch,
  onUndo,
  onSwitchColumn,
  onExecuteMove,
  onShowFinalScores,
}: {
  readonly displayState: ViewerGameState;
  readonly actingSeat: number;
  readonly actingPlayer: ViewerPlayerState | undefined;
  readonly use3dBoard: boolean;
  readonly showInspector: boolean;
  readonly canControl: boolean;
  readonly isReplayMode: boolean;
  readonly isMoveModeActive: boolean;
  readonly isMutating: boolean;
  readonly hasModalOpen: boolean;
  readonly aiDriver: AiDriverState;
  readonly triggerSfx: (key: string) => void;
  readonly onSwitchHotseatSeat: (seat: number | null) => void;
  readonly onDispatch: (cmd: ScytheCommand) => void;
  readonly onUndo: (seatIndex: number, mode: "step" | "turn") => void;
  readonly onSwitchColumn: (
    seatIndex: number,
    nextSection: 0 | 1 | 2 | 3,
  ) => void;
  readonly onExecuteMove: (steps: readonly MoveStepInput[]) => void;
  readonly onShowFinalScores: () => void;
}): ReactElement {
  const matDockCollapsed = useUiSelector((s) => s.context.matDockCollapsed);
  const showFactoryPanel =
    !matDockCollapsed || displayState.turn.selectedSectionIndex === "factory";
  const isPlayingTurn =
    canControl &&
    actingSeat === displayState.turn.activeSeat &&
    displayState.phase === "playing";
  return (
    <>
      <main className="board-stage">
        <div className="board-stage-canvas">
          {use3dBoard ? (
            <HexBoard3DCanvas
              state={displayState}
              activeSeat={actingSeat}
              isMoveModeActive={isMoveModeActive}
              canAct={canControl && displayState.phase === "playing"}
              onExecuteMove={onExecuteMove}
              onPlaySfx={triggerSfx}
              isMutating={isMutating}
            />
          ) : (
            <HexBoardCanvas state={displayState} activeSeat={actingSeat} />
          )}
        </div>
      </main>
      <LeftBoardPanel
        state={displayState}
        actingSeat={actingSeat}
        hasModalOpen={hasModalOpen}
      />
      {showInspector ? (
        <div className="inspector-corner-drawer">
          <HexInspectorBar
            state={displayState}
            actingSeat={actingSeat}
            isMoveModeActive={isMoveModeActive}
            canAct={canControl && displayState.phase === "playing"}
            onExecuteMove={onExecuteMove}
            isMutating={isMutating}
          />
        </div>
      ) : null}
      {actingPlayer === undefined ? null : (
        <div className="mat-dock">
          <PlayerMatPanel
            state={displayState}
            player={actingPlayer}
            actingSeat={actingSeat}
            isMutating={isMutating || !canControl}
            onCommand={onDispatch}
            onUndo={(mode) => {
              onUndo(actingSeat, mode);
            }}
            onSwitchColumn={(next) => {
              onSwitchColumn(actingSeat, next);
            }}
          />
          {showFactoryPanel ? (
            <FactoryCardPanel
              state={displayState}
              player={actingPlayer}
              isActingTurn={isPlayingTurn}
              isMutating={isMutating}
              onSelectFactorySection={() => {
                onDispatch({
                  type: "CHOOSE_SECTION",
                  seatIndex: actingPlayer.seatIndex,
                  sectionIndex: "factory",
                });
              }}
              onExecuteFactoryTop={onDispatch}
              onExecuteFactoryBottom={onDispatch}
            />
          ) : null}
        </div>
      )}
      <CivNextActionPill
        displayState={displayState}
        actingSeat={actingSeat}
        actingPlayer={actingPlayer}
        canControl={canControl}
        isReplayMode={isReplayMode}
        isMoveModeActive={isMoveModeActive}
        isMutating={isMutating}
        aiDriver={aiDriver}
        onSwitchHotseatSeat={onSwitchHotseatSeat}
        onDispatch={onDispatch}
        onUndo={(mode) => {
          onUndo(actingSeat, mode);
        }}
        onExecuteMove={onExecuteMove}
        onPlaySfx={triggerSfx}
        onShowFinalScores={onShowFinalScores}
      />
    </>
  );
}

function ActiveGameView({
  gameId,
  summary,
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
  readonly summary: GameSummary;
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
  const { mode, has3dModels } = useAssets();
  const { triggerSfx } = useScytheAudio(isReplayMode ? null : displayState);
  const replaySeq = useUiSelector((s) => s.context.replaySeq);
  const hotseatSeatIndex = useUiSelector((s) => s.context.hotseatSeatIndex);
  const cameraMode = useUiSelector((s) => s.context.cameraMode);
  const activeDrawer = useUiSelector((s) => s.context.activeDrawer);
  const leftPanelCollapsed = useUiSelector((s) => s.context.leftPanelCollapsed);
  const [gameOverDismissed, setGameOverDismissed] = useState(false);
  const [inspectorOverride, setInspectorOverride] = useState<boolean | null>(
    null,
  );

  const { actingSeat, isSpectator, canControl, isMoveModeActive } =
    resolveSeatAndMode(displayState, hotseatSeatIndex, isReplayMode);
  const actingPlayer =
    displayState.players[actingSeat] ??
    displayState.players[displayState.turn.activeSeat] ??
    displayState.players[0];
  const use3dBoard = mode === "steam" && has3dModels && cameraMode === "3d";
  const showInspector = inspectorOverride ?? !use3dBoard;
  const toasts = useStatDeltaToasts(actingPlayer, displayState.seq);
  const hasModalOpen =
    displayState.turn.activeCombat !== null ||
    displayState.turn.pendingEncounter !== null ||
    displayState.turn.pendingFactoryClaim ||
    activeDrawer !== "none";

  useInterruptSfx(displayState, actionError, triggerSfx);
  useUndoShortcut(
    canControl && !isMutating && !hasModalOpen && displayState.turn.canUndoStep,
    () => {
      onUndo(actingSeat, "step");
    },
  );

  const handleExecuteMove = (steps: readonly MoveStepInput[]): void => {
    if (displayState.turn.selectedSectionIndex === "factory") {
      const first = steps[0];
      if (first !== undefined) {
        onDispatch({
          type: "BOTTOM_FACTORY_MOVE",
          seatIndex: actingSeat,
          unitId: first.unitId,
          toHexId: first.toHexId,
          carriedWorkerIds: [...first.carriedWorkerIds],
          carriedResourceIds: [...first.carriedResourceIds],
        });
      }
      return;
    }
    onDispatch({
      type: "TOP_MOVE",
      seatIndex: actingSeat,
      mode: "move",
      steps: steps.map((s) => ({
        unitId: s.unitId,
        toHexId: s.toHexId,
        carriedWorkerIds: [...s.carriedWorkerIds],
        carriedResourceIds: [...s.carriedResourceIds],
      })),
    });
  };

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
    <div
      ref={shellRef}
      className="game-shell"
      data-left-panel={leftPanelCollapsed ? "collapsed" : "expanded"}
    >
      <FactionBar
        state={displayState}
        actingSeat={actingSeat}
        syncStatus={syncStatus}
        canControl={canControl}
        isMutating={isMutating}
        summaryVersion={summary.version}
        showInspector={showInspector}
        onToggleInspector={() => {
          setInspectorOverride(!showInspector);
        }}
        onSwitchHotseatSeat={onSwitchHotseatSeat}
        onUndo={onUndo}
        onShowFinalScores={() => {
          setGameOverDismissed(false);
        }}
      />
      <GameBanners
        staleCount={staleCount}
        isReplayMode={isReplayMode}
        replaySeq={replaySeq}
        actionError={actionError}
        onClearError={onClearError}
      />
      {hasModalOpen || toasts.length === 0 ? null : (
        <div
          role="region"
          aria-label="Status updates"
          aria-live="polite"
          className="stat-toast-region"
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`stat-toast ${t.isGain ? "is-gain" : "is-loss"}`}
            >
              {t.text}
            </div>
          ))}
        </div>
      )}
      {displayState.phase === "auction" ? (
        <AuctionModal
          state={displayState}
          actingSeat={actingSeat}
          isMutating={isMutating || !canControl}
          onPlaceBid={onDispatch}
        />
      ) : (
        <ActiveBoardWorkspace
          displayState={displayState}
          actingSeat={actingSeat}
          actingPlayer={actingPlayer}
          use3dBoard={use3dBoard}
          showInspector={showInspector}
          canControl={canControl}
          isReplayMode={isReplayMode}
          isMoveModeActive={isMoveModeActive}
          isMutating={isMutating}
          hasModalOpen={hasModalOpen}
          aiDriver={aiDriver}
          triggerSfx={triggerSfx}
          onSwitchHotseatSeat={onSwitchHotseatSeat}
          onDispatch={onDispatch}
          onUndo={onUndo}
          onSwitchColumn={onSwitchColumn}
          onExecuteMove={handleExecuteMove}
          onShowFinalScores={() => {
            setGameOverDismissed(false);
          }}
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
  );
}

export function GameViewPage({
  gameId,
}: {
  readonly gameId: string;
}): ReactElement {
  const sync = useGameSync(gameId);
  const replaySeq = useUiSelector((s) => s.context.replaySeq);
  const [actionError, setActionError] = useState<string | null>(null);
  const viewQuery = useQuery(trpc.games.getView.queryOptions({ gameId }));
  const loadedView = Loaded.fromQuery(viewQuery);
  const replayQuery = useQuery({
    ...trpc.games.getReplayState.queryOptions({
      gameId,
      targetSeq: replaySeq ?? 0,
    }),
    enabled: replaySeq !== null,
  });

  const invalidateGame = (): void => {
    void queryClient.invalidateQueries(
      trpc.games.getView.queryFilter({ gameId }),
    );
    void queryClient.invalidateQueries(
      trpc.games.getLedger.queryFilter({ gameId }),
    );
  };

  const submitMutation = useMutation(
    trpc.games.submitCommand.mutationOptions({
      onSuccess: (_res, variables) => {
        setActionError(null);
        if (
          variables.command.type === "TOP_MOVE" ||
          variables.command.type === "BOTTOM_FACTORY_MOVE"
        ) {
          uiStore.trigger.clearMoveDraft();
        }
        invalidateGame();
      },
      onError: (err) => {
        setActionError(err.message);
      },
    }),
  );

  const undoMutation = useMutation(
    trpc.games.undo.mutationOptions({
      onSuccess: () => {
        setActionError(null);
        uiStore.trigger.clearMoveDraft();
        uiStore.trigger.clearBoardPick();
        invalidateGame();
      },
      onError: (err) => {
        setActionError(err.message);
      },
    }),
  );

  const liveData = viewQuery.data;
  const aiDriver = useAiDriver({
    gameId,
    version: liveData?.summary.version ?? 0,
    displayState: liveData?.view ?? null,
    isReplayMode: replaySeq !== null && replayQuery.data !== undefined,
    isMutating: submitMutation.isPending || undoMutation.isPending,
  });

  const handleSwitchColumn = (
    seatIndex: number,
    nextSection: 0 | 1 | 2 | 3,
    expectedVersion: number,
  ): void => {
    void (async () => {
      try {
        const undone = await undoMutation.mutateAsync({
          gameId,
          expectedVersion,
          seatIndex,
          mode: "step",
        });
        await submitMutation.mutateAsync({
          gameId,
          expectedVersion: undone.summary.version,
          command: {
            type: "CHOOSE_SECTION",
            seatIndex,
            sectionIndex: nextSection,
          },
        });
      } catch {
        // Mutation onError handlers already surface errors.
      }
    })();
  };

  return (
    <LoadingBlock
      value={loadedView}
      fallback={
        <main className="lobby-shell">
          <p>Loading Scythe campaign...</p>
        </main>
      }
      renderError={(errors) => (
        <main className="lobby-shell">
          <div role="alert" className="error-banner">
            Failed to load game: {Loaded.messageOf(errors[0].error)}
          </div>
          <Link to="/" className="btn">
            Return to Lobby
          </Link>
        </main>
      )}
    >
      {(viewData, meta) => {
        const { summary, view } = viewData;
        if (view === null || summary.status === "LOBBY") {
          return <LobbyWaitingRoom summary={summary} />;
        }
        const isReplayMode =
          replaySeq !== null && replayQuery.data !== undefined;
        return (
          <ActiveGameView
            gameId={gameId}
            summary={summary}
            liveView={view}
            displayState={isReplayMode ? replayQuery.data.view : view}
            isReplayMode={isReplayMode}
            syncStatus={sync.status}
            staleCount={meta.errors.length}
            actionError={actionError}
            aiDriver={aiDriver}
            onClearError={() => {
              setActionError(null);
            }}
            onSwitchHotseatSeat={(seatIndex) => {
              uiStore.trigger.setHotseatSeat({ seatIndex });
              void queryClient.invalidateQueries(
                trpc.games.getView.queryFilter({ gameId }),
              );
            }}
            onDispatch={(command) => {
              submitMutation.mutate({
                gameId,
                expectedVersion: summary.version,
                command,
              });
            }}
            onUndo={(seatIndex, mode) => {
              undoMutation.mutate({
                gameId,
                expectedVersion: summary.version,
                seatIndex,
                mode,
              });
            }}
            onSwitchColumn={(seatIndex, nextSection) => {
              handleSwitchColumn(seatIndex, nextSection, summary.version);
            }}
            isMutating={submitMutation.isPending || undoMutation.isPending}
          />
        );
      }}
    </LoadingBlock>
  );
}
