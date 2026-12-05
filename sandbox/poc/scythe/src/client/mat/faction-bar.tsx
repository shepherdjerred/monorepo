import type { ReactElement } from "react";
import { Link } from "@tanstack/react-router";
import {
  Award,
  Compass,
  Layers,
  LogOut,
  RotateCcw,
  ScrollText,
  Target,
  Undo2,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useAssets } from "#client/app/asset-context.tsx";
import { useTriggerSfx } from "#client/app/audio-engine.ts";
import {
  type LeftPanelView,
  uiStore,
  useUiSelector,
} from "#client/app/ui-store.ts";
import type { GameSyncStatus } from "#client/app/use-game-sync.ts";
import { toBoardStateForMovement } from "#client/board/board-renderer.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import { PLAYER_MATS } from "#engine/data/player-mats.ts";
import { STRUCTURE_BONUSES } from "#engine/data/structure-bonuses.ts";
import {
  getControlledResources,
  getControlledTerritoriesForScoring,
  getPlayerDeployedUnits,
} from "#engine/rules/control.ts";
import type { ResourceType } from "#engine/types/effects.ts";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";
import type { CanonicalGameState } from "#engine/types/state.ts";
import { formatHexShort } from "#shared/hex-labels.ts";

type FactionBarProps = {
  readonly state: ViewerGameState;
  readonly actingSeat: number;
  readonly syncStatus: GameSyncStatus;
  readonly canControl: boolean;
  readonly isMutating: boolean;
  readonly summaryVersion: number;
  readonly showInspector: boolean;
  readonly onToggleInspector: () => void;
  readonly onSwitchHotseatSeat: (seatIndex: number | null) => void;
  readonly onUndo: (seatIndex: number, mode: "step" | "turn") => void;
  readonly onShowFinalScores: () => void;
};

const RESOURCE_KINDS: readonly {
  readonly kind: ResourceType;
  readonly label: string;
  readonly short: string;
}[] = [
  { kind: "food", label: "Food", short: "F" },
  { kind: "wood", label: "Wood", short: "W" },
  { kind: "metal", label: "Metal", short: "M" },
  { kind: "oil", label: "Oil", short: "O" },
];

function syncBadgeLabel(status: GameSyncStatus): string {
  switch (status) {
    case "connected":
      return "LIVE";
    case "connecting":
      return "SYNC";
    case "error":
      return "RETRY";
    case "idle":
      return "IDLE";
  }
}

function buildResourceSummaries(
  boardState: CanonicalGameState,
  seatIndex: number,
): readonly {
  readonly kind: ResourceType;
  readonly count: number;
  readonly title: string;
  readonly short: string;
}[] {
  const controlled = getControlledResources(boardState, seatIndex);
  return RESOURCE_KINDS.map(({ kind, label, short }) => {
    const matching = controlled.filter((r) => r.type === kind);
    const byHex = new Map<string, number>();
    for (const r of matching) {
      byHex.set(r.hexId, (byHex.get(r.hexId) ?? 0) + 1);
    }
    const breakdown = [...byHex.entries()]
      .map(([hId, cnt]) => `${formatHexShort(hId)} (${String(cnt)})`)
      .join(", ");
    const title =
      matching.length === 0
        ? `${label}: 0 controlled`
        : `${label} (${String(matching.length)}): ${breakdown}`;
    return { kind, count: matching.length, title, short };
  });
}

function StatIcon({
  iconKey,
  fallback,
  value,
  title,
}: {
  readonly iconKey: string;
  readonly fallback: string;
  readonly value: string;
  readonly title: string;
}): ReactElement {
  const { mode, getAssetUrl } = useAssets();
  const iconUrl = mode === "steam" ? getAssetUrl(`icons/${iconKey}`) : null;
  return (
    <span className="stat-chip-inline" title={title}>
      {iconUrl === null ? (
        <span>{fallback}</span>
      ) : (
        <img
          src={iconUrl}
          alt=""
          width={13}
          height={13}
          style={{ objectFit: "contain" }}
        />
      )}
      <span>{value}</span>
    </span>
  );
}

function ActiveCommanderSection({
  state,
  actingPlayer,
  actingSeat,
  onSwitchHotseatSeat,
}: {
  readonly state: ViewerGameState;
  readonly actingPlayer: ViewerPlayerState;
  readonly actingSeat: number;
  readonly onSwitchHotseatSeat: (seatIndex: number | null) => void;
}): ReactElement {
  const { mode, getAssetUrl } = useAssets();
  const faction = FACTIONS[actingPlayer.faction];
  const mat = PLAYER_MATS[actingPlayer.playerMat];
  const emblemUrl =
    mode === "steam" ? getAssetUrl(`factions/${actingPlayer.faction}`) : null;
  const isTurn = actingPlayer.seatIndex === state.turn.activeSeat;

  return (
    <div
      className="topbar-commander"
      style={{ borderLeftColor: faction.colorHex }}
    >
      {emblemUrl === null ? null : (
        <img
          src={emblemUrl}
          alt=""
          width={22}
          height={22}
          style={{ borderRadius: "4px", objectFit: "cover" }}
        />
      )}
      <div className="topbar-commander-meta">
        <div style={{ display: "flex", alignItems: "center", gap: "0.3rem" }}>
          <strong className="topbar-commander-name">
            {actingPlayer.displayName}
          </strong>
          {actingPlayer.aiDifficulty === null ? null : (
            <span
              className="ai-badge"
              title={`AI (${actingPlayer.aiDifficulty})`}
            >
              AI
            </span>
          )}
          {isTurn ? <span className="badge badge-active">Turn</span> : null}
        </div>
        <span className="topbar-commander-sub">
          {mat.name} · P{String(mat.turnOrderPriority)}
        </span>
      </div>
      {state.config.hotseatMode ? (
        <select
          aria-label="Hotseat seat"
          className="select topbar-hotseat-select"
          value={actingSeat}
          onChange={(e) => {
            onSwitchHotseatSeat(Number(e.target.value));
          }}
        >
          {state.players.map((p) => (
            <option key={p.seatIndex} value={p.seatIndex}>
              S{String(p.seatIndex + 1)}: {p.displayName}
            </option>
          ))}
        </select>
      ) : null}
    </div>
  );
}

function EmpireStatsCluster({
  boardState,
  actingPlayer,
  onOpenView,
}: {
  readonly boardState: CanonicalGameState;
  readonly actingPlayer: ViewerPlayerState;
  readonly onOpenView: (view: LeftPanelView) => void;
}): ReactElement {
  const resources = buildResourceSummaries(boardState, actingPlayer.seatIndex);
  const territories = getControlledTerritoriesForScoring(
    boardState,
    actingPlayer.seatIndex,
  ).length;
  const workers = getPlayerDeployedUnits(
    boardState,
    actingPlayer.seatIndex,
    "worker",
  ).length;

  return (
    <div className="topbar-stats-cluster">
      <div className="topbar-resources-group" aria-label="Controlled resources">
        {resources.map((res) => (
          <span
            key={res.kind}
            className={`topbar-res-pill ${res.count === 0 ? "is-empty" : ""}`}
            title={res.title}
          >
            <StatIcon
              iconKey={res.kind}
              fallback={res.short}
              value={String(res.count)}
              title={res.title}
            />
          </span>
        ))}
      </div>

      <div className="topbar-yields-group" aria-label="Empire stats and tracks">
        <span className="topbar-stat-pill" title="Coins">
          <StatIcon
            iconKey="coin"
            fallback="$"
            value={String(actingPlayer.coins)}
            title="Coins"
          />
        </span>
        <button
          type="button"
          className="topbar-stat-btn"
          title="View Power Track"
          onClick={() => {
            onOpenView("power");
          }}
        >
          <StatIcon
            iconKey="power"
            fallback="⚡"
            value={String(actingPlayer.power)}
            title="Power Track"
          />
        </button>
        <button
          type="button"
          className="topbar-stat-btn"
          title="View Popularity Track"
          onClick={() => {
            onOpenView("popularity");
          }}
        >
          <StatIcon
            iconKey="popularity"
            fallback="♥"
            value={String(actingPlayer.popularity)}
            title="Popularity Track"
          />
        </button>
        <button
          type="button"
          className="topbar-stat-btn"
          title="View Combat Cards"
          onClick={() => {
            onOpenView("combat");
          }}
        >
          <StatIcon
            iconKey="combat_card"
            fallback="CC"
            value={String(actingPlayer.combatCardCount)}
            title="Combat Cards"
          />
        </button>
        <button
          type="button"
          className="topbar-stat-btn"
          title="View Triumph Stars"
          onClick={() => {
            onOpenView("stars");
          }}
        >
          <StatIcon
            iconKey="star"
            fallback="★"
            value={`${String(actingPlayer.stars.length)}/6`}
            title="Triumph Stars"
          />
        </button>
        <span
          className="topbar-stat-pill"
          title="Controlled territories for scoring"
        >
          <span>⬡ {String(territories)}</span>
        </span>
        <span className="topbar-stat-pill" title="Workers deployed on board">
          <StatIcon
            iconKey="worker"
            fallback="W"
            value={`${String(workers)}/8`}
            title="Deployed Workers"
          />
        </span>
      </div>
    </div>
  );
}

function OpponentsStrip({
  state,
  actingSeat,
  onInspectOpponent,
}: {
  readonly state: ViewerGameState;
  readonly actingSeat: number;
  readonly onInspectOpponent: () => void;
}): ReactElement | null {
  const { mode, getAssetUrl } = useAssets();
  const opponents = state.players.filter((p) => p.seatIndex !== actingSeat);
  if (opponents.length === 0) {
    return null;
  }

  return (
    <div className="topbar-opponents" aria-label="Opponents">
      {opponents.map((opp) => {
        const faction = FACTIONS[opp.faction];
        const isTurn = opp.seatIndex === state.turn.activeSeat;
        const isOverlap = opp.seatIndex === state.turn.overlapPriorSeat;
        const emblemUrl =
          mode === "steam" ? getAssetUrl(`factions/${opp.faction}`) : null;
        return (
          <button
            key={opp.seatIndex}
            type="button"
            className={`topbar-opponent-pill ${isTurn ? "is-active" : ""} ${isOverlap ? "is-overlap" : ""}`}
            style={{ borderLeftColor: faction.colorHex }}
            title={`${opp.displayName} (${faction.name}) · ★${String(opp.stars.length)} · $${String(opp.coins)}`}
            onClick={onInspectOpponent}
          >
            {emblemUrl === null ? null : (
              <img
                src={emblemUrl}
                alt=""
                width={14}
                height={14}
                style={{ borderRadius: "2px" }}
              />
            )}
            <span className="topbar-opp-name">{opp.displayName}</span>
            {opp.aiDifficulty === null ? null : (
              <span className="ai-badge" title={`AI (${opp.aiDifficulty})`}>
                AI
              </span>
            )}
            <span className="topbar-opp-nums">
              ★{String(opp.stars.length)} ${String(opp.coins)}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function AudioControls(): ReactElement {
  const audioMuted = useUiSelector((s) => s.context.audioMuted);
  const musicVolume = useUiSelector((s) => s.context.musicVolume);
  const pct = Math.round(musicVolume * 100);
  const label = audioMuted ? "Unmute Audio" : "Mute Audio";

  return (
    <div className="audio-controls-pill" aria-label="Audio controls">
      <button
        type="button"
        className="btn btn-sm btn-ghost"
        style={{ minBlockSize: "24px", padding: "0.15rem 0.35rem" }}
        aria-label={label}
        title={label}
        onClick={() => {
          uiStore.trigger.setAudioMuted({ muted: !audioMuted });
        }}
      >
        {audioMuted ? <VolumeX size={14} /> : <Volume2 size={14} />}
      </button>
      <input
        aria-label="Master volume"
        className="audio-slider"
        type="range"
        min={0}
        max={100}
        value={audioMuted ? 0 : pct}
        onChange={(e) => {
          const next = Number(e.target.value) / 100;
          if (audioMuted && next > 0) {
            uiStore.trigger.setAudioMuted({ muted: false });
          }
          uiStore.trigger.setMusicVolume({ volume: next });
          uiStore.trigger.setSfxVolume({ volume: Math.min(1, next * 1.4) });
        }}
      />
    </div>
  );
}

function UndoControls({
  canControl,
  state,
  isMutating,
  undoTitle,
  actingSeat,
  onUndo,
}: {
  readonly canControl: boolean;
  readonly state: ViewerGameState;
  readonly isMutating: boolean;
  readonly undoTitle: string;
  readonly actingSeat: number;
  readonly onUndo: (seatIndex: number, mode: "step" | "turn") => void;
}): ReactElement | null {
  const triggerSfx = useTriggerSfx();
  if (!canControl || !state.turn.canUndoStep) {
    return null;
  }
  return (
    <>
      <button
        type="button"
        className="btn btn-sm"
        aria-label={undoTitle}
        title={undoTitle}
        disabled={isMutating}
        onClick={() => {
          triggerSfx("sfx_click_button");
          onUndo(actingSeat, "step");
        }}
      >
        <Undo2 size={13} />
      </button>
      {state.turn.canUndoTurn ? (
        <button
          type="button"
          className="btn btn-sm"
          aria-label="Reset turn to start"
          title="Reset turn to start"
          disabled={isMutating}
          onClick={() => {
            triggerSfx("sfx_click_button");
            onUndo(actingSeat, "turn");
          }}
        >
          <RotateCcw size={13} />
        </button>
      ) : null}
    </>
  );
}

export function FactionBar({
  state,
  actingSeat,
  syncStatus,
  canControl,
  isMutating,
  summaryVersion,
  showInspector,
  onToggleInspector,
  onSwitchHotseatSeat,
  onUndo,
  onShowFinalScores,
}: FactionBarProps): ReactElement {
  const { mode, has3dModels, getAssetUrl } = useAssets();
  const triggerSfx = useTriggerSfx();
  const cameraMode = useUiSelector((s) => s.context.cameraMode);
  const structureBonus = STRUCTURE_BONUSES[state.structureBonusId];
  const bonusIconUrl =
    mode === "steam" ? getAssetUrl("icons/structure_bonus") : null;
  const actingPlayer =
    state.players[actingSeat] ??
    state.players[state.turn.activeSeat] ??
    state.players[0];
  const boardState = toBoardStateForMovement(state);
  const undoTitle =
    state.turn.undoBlockedReason === null
      ? `Undo ${state.turn.lastUndoableActionLabel ?? "last action"} (v${String(summaryVersion)})`
      : `Undo blocked: ${state.turn.undoBlockedReason}`;

  const openLeftView = (view: LeftPanelView): void => {
    triggerSfx("sfx_click_button");
    uiStore.trigger.setLeftPanelView({ view });
  };

  return (
    <header className="faction-bar">
      {actingPlayer === undefined ? null : (
        <ActiveCommanderSection
          state={state}
          actingPlayer={actingPlayer}
          actingSeat={actingSeat}
          onSwitchHotseatSeat={onSwitchHotseatSeat}
        />
      )}
      {actingPlayer === undefined ? null : (
        <EmpireStatsCluster
          boardState={boardState}
          actingPlayer={actingPlayer}
          onOpenView={openLeftView}
        />
      )}
      <OpponentsStrip
        state={state}
        actingSeat={actingSeat}
        onInspectOpponent={() => {
          openLeftView("faction");
        }}
      />

      <div className="faction-bar-controls">
        <span className="badge badge-active">
          R{String(state.turn.roundNumber)}
        </span>
        <span
          className="badge topbar-bonus-badge"
          title={`${structureBonus.name}: ${structureBonus.description}`}
        >
          {bonusIconUrl === null ? null : (
            <img src={bonusIconUrl} alt="" width={12} height={12} />
          )}
          <span className="topbar-bonus-text">{structureBonus.name}</span>
        </span>
        <span
          className={
            syncStatus === "connected"
              ? "badge badge-success"
              : "badge badge-warn"
          }
        >
          {syncBadgeLabel(syncStatus)}
        </span>

        {mode === "steam" && has3dModels ? (
          <button
            type="button"
            className="btn btn-sm"
            title="Toggle 3D / 2D board view"
            onClick={() => {
              triggerSfx("sfx_click_button");
              uiStore.trigger.setCameraMode({
                mode: cameraMode === "3d" ? "2d" : "3d",
              });
            }}
          >
            <Layers size={12} />
            {cameraMode === "3d" ? "3D" : "2D"}
          </button>
        ) : null}

        <button
          type="button"
          className="btn btn-sm"
          title="Secret Objectives"
          onClick={() => {
            triggerSfx("sfx_click_button");
            uiStore.trigger.setDrawer({ drawer: "objectives" });
          }}
        >
          <Target size={12} />
          <span className="topbar-btn-label">Obj</span>
        </button>
        <button
          type="button"
          className="btn btn-sm"
          title="Triumph Tracks"
          onClick={() => {
            triggerSfx("sfx_click_button");
            uiStore.trigger.setDrawer({ drawer: "tracks" });
          }}
        >
          <Award size={12} />
          <span className="topbar-btn-label">Tracks</span>
        </button>
        <button
          type="button"
          className="btn btn-sm"
          title="Action Log & Replay"
          onClick={() => {
            triggerSfx("sfx_click_button");
            uiStore.trigger.setDrawer({ drawer: "log" });
          }}
        >
          <ScrollText size={12} />
          <span className="topbar-btn-label">Log</span>
        </button>
        <button
          type="button"
          className={`btn btn-sm ${showInspector ? "btn-primary" : ""}`}
          title="Toggle Hex Inspector"
          onClick={() => {
            triggerSfx("sfx_click_button");
            onToggleInspector();
          }}
        >
          <Compass size={12} />
          <span className="topbar-btn-label">Hex</span>
        </button>

        <UndoControls
          canControl={canControl}
          state={state}
          isMutating={isMutating}
          undoTitle={undoTitle}
          actingSeat={actingSeat}
          onUndo={onUndo}
        />
        {state.phase === "game_over" ? (
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={onShowFinalScores}
          >
            Scores
          </button>
        ) : null}

        <AudioControls />
        <Link to="/" className="btn btn-sm" title="Return to Lobby">
          <LogOut size={12} />
          <span className="topbar-btn-label">Lobby</span>
        </Link>
      </div>
    </header>
  );
}
