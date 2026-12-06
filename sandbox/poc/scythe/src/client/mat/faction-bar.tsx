import { EmpireStatsCluster } from "./empire-stats.tsx";
import { AudioControls } from "./audio-controls.tsx";
import "#client/styles/strategic-ribbon.css";
import { useState, type CSSProperties, type ReactElement } from "react";
import { Link } from "@tanstack/react-router";
import {
  Calculator,
  ChevronDown,
  History,
  LogOut,
  Settings,
  Shield,
  Trophy,
  WifiOff,
} from "lucide-react";
import { useAssets } from "#client/app/asset-context.tsx";
import { useTriggerSfx } from "#client/app/audio-engine.ts";
import { uiStore } from "#client/app/ui-store.ts";
import { focusFactionOnBoard } from "#client/app/board-interaction.ts";
import type { LedgerDelta } from "#engine/types/ledger.ts";
import { describeDecision } from "#client/mat/turn-status.ts";
import type { GameSyncStatus } from "#client/app/use-game-sync.ts";
import { toBoardStateForMovement } from "#client/board/board-state.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import { PublicMatsDialog } from "./public-mats-dialog.tsx";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";

type FactionBarProps = {
  readonly state: ViewerGameState;
  readonly actingSeat: number;
  readonly syncStatus: GameSyncStatus;
  readonly isReplayMode: boolean;
  readonly receipt: {
    readonly seq: number;
    readonly deltas: readonly LedgerDelta[];
  } | null;
  readonly onSwitchHotseatSeat: (seatIndex: number | null) => void;
  readonly onShowFinalScores: () => void;
  readonly setCameraSettingsHost: (host: HTMLDivElement | null) => void;
};

function attachSettingsDismissal(menu: HTMLDetailsElement | null) {
  if (!menu) return;
  // The renderer places its controls here through a portal; listen on the actual menu.
  const escape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !menu.open) return;
    event.preventDefault();
    menu.open = false;
    menu.querySelector("summary")?.focus();
  };
  const outside = (event: PointerEvent) => {
    if (
      menu.open &&
      event.target instanceof Node &&
      !menu.contains(event.target)
    )
      menu.open = false;
  };
  menu.addEventListener("keydown", escape);
  document.addEventListener("pointerdown", outside);
  return () => {
    menu.removeEventListener("keydown", escape);
    document.removeEventListener("pointerdown", outside);
  };
}

function ActiveCommanderSection({
  state,
  actingPlayer,
  actingSeat,
}: {
  readonly state: ViewerGameState;
  readonly actingPlayer: ViewerPlayerState;
  readonly actingSeat: number;
}): ReactElement {
  const { mode, getAssetUrl } = useAssets();
  const [inspecting, setInspecting] = useState(false);
  const faction = FACTIONS[actingPlayer.faction];
  const emblemUrl =
    mode === "steam" ? getAssetUrl(`factions/${actingPlayer.faction}`) : null;
  const spectating = state.viewerSeat === null && !state.config.hotseatMode;
  const auction = state.phase === "auction";
  const name = auction ? actingPlayer.displayName : faction.name;
  const identity = spectating ? "Watching " + name : name;
  const description = auction
    ? "Faction auction"
    : "Center the map on " + faction.name;

  return (
    <div
      className="topbar-commander"
      style={{ borderLeftColor: faction.colorHex }}
    >
      <button
        type="button"
        className="turn-identity"
        aria-label={description}
        title={description}
        onClick={() => {
          focusFactionOnBoard(actingSeat);
        }}
      >
        {emblemUrl === null ? (
          <Shield
            className="ribbon-crest"
            aria-hidden="true"
            size={28}
            fill={faction.colorHex}
            strokeWidth={1.25}
          />
        ) : (
          <img alt="" width={28} height={28} src={emblemUrl} />
        )}
      </button>
      {auction ? (
        <span className="turn-identity-name">{identity}</span>
      ) : (
        <button
          type="button"
          className="turn-identity roster-open"
          aria-haspopup="dialog"
          aria-label={identity + " · Inspect player mats"}
          onClick={() => {
            setInspecting(true);
          }}
        >
          <span className="turn-identity-name">{identity}</span>
          <ChevronDown aria-hidden="true" size={13} />
        </button>
      )}
      {inspecting && !auction && (
        <PublicMatsDialog
          state={state}
          initialSeat={actingSeat}
          onClose={() => {
            setInspecting(false);
          }}
        />
      )}
    </div>
  );
}

function HotseatSettings({
  state,
  actingSeat,
  onSwitchHotseatSeat,
}: Pick<FactionBarProps, "state" | "actingSeat" | "onSwitchHotseatSeat">) {
  if (!state.config.hotseatMode) return null;
  const humans = state.players.filter((player) => player.aiDifficulty === null);
  if (humans.length < 2) return null;
  return (
    <label className="ribbon-seat-setting">
      Hotseat seat
      <select
        className="select topbar-hotseat-select"
        value={actingSeat}
        onChange={(event) => {
          onSwitchHotseatSeat(Number(event.target.value));
        }}
      >
        {humans.map((player) => (
          <option key={player.seatIndex} value={player.seatIndex}>
            {String(player.seatIndex + 1)} · {player.displayName}
          </option>
        ))}
      </select>
    </label>
  );
}

export function FactionBar({
  state,
  actingSeat,
  syncStatus,
  isReplayMode,
  receipt,
  onSwitchHotseatSeat,
  onShowFinalScores,
  setCameraSettingsHost,
}: FactionBarProps): ReactElement {
  const triggerSfx = useTriggerSfx();
  const actingPlayer =
    state.players[actingSeat] ??
    state.players[state.turn.activeSeat] ??
    state.players[0];
  const boardState = toBoardStateForMovement(state);
  const nameplate: CSSProperties & { "--nameplate-color": string } = {
    "--nameplate-color":
      actingPlayer === undefined
        ? "#5b5649"
        : FACTIONS[actingPlayer.faction].colorHex,
  };
  return (
    <header className="faction-bar strategic-ribbon" aria-label="Game overview">
      <div className="faction-line" style={nameplate}>
        {actingPlayer === undefined ? null : (
          <ActiveCommanderSection
            state={state}
            actingPlayer={actingPlayer}
            actingSeat={actingSeat}
          />
        )}
        <div role="status" className="ribbon-turn">
          <span className="turn-status">
            {isReplayMode
              ? "Reviewing turn history"
              : describeDecision(state, actingSeat)}
          </span>
          {state.phase !== "auction" && (
            <span className="turn-count">
              Turn{" "}
              {String(
                (state.turn.roundNumber - 1) * state.players.length +
                  state.turn.activeSeat +
                  1,
              )}
            </span>
          )}
        </div>
      </div>
      {actingPlayer === undefined ? null : (
        <EmpireStatsCluster
          state={state}
          boardState={boardState}
          actingPlayer={actingPlayer}
          receipt={receipt}
        />
      )}
      <div className="faction-bar-controls">
        {syncStatus === "error" && (
          <span
            role="status"
            className="ribbon-connection"
            title="Connection lost · retrying"
          >
            <WifiOff aria-hidden="true" size={16} />
            <span className="ribbon-connection-label">
              Connection lost · retrying
            </span>
          </span>
        )}
        <button
          type="button"
          className="btn btn-sm ribbon-utility"
          aria-label="Score"
          title="Score calculator"
          onClick={() => {
            triggerSfx("sfx_click_button");
            uiStore.trigger.setDrawer({ drawer: "score" });
          }}
        >
          <Calculator size={16} aria-hidden="true" />
          <span className="topbar-btn-label">Score</span>
        </button>
        <button
          type="button"
          className="btn btn-sm ribbon-utility"
          aria-label="History"
          title="Turn history"
          onClick={() => {
            triggerSfx("sfx_click_button");
            uiStore.trigger.setDrawer({ drawer: "log" });
          }}
        >
          <History size={16} aria-hidden="true" />
          <span className="topbar-btn-label">History</span>
        </button>
        {state.phase === "game_over" ? (
          <button
            type="button"
            className="btn btn-sm ribbon-utility"
            aria-label="Final results"
            title="Final scores"
            onClick={onShowFinalScores}
          >
            <Trophy size={16} aria-hidden="true" />
            <span className="topbar-btn-label">Results</span>
          </button>
        ) : null}

        <details className="turn-settings" ref={attachSettingsDismissal}>
          <summary
            className="ribbon-utility"
            aria-label="Settings"
            title="Settings"
          >
            <Settings size={16} aria-hidden="true" />
            <span className="topbar-btn-label">Settings</span>
          </summary>
          <div>
            <div ref={setCameraSettingsHost} />
            <AudioControls />
            <HotseatSettings
              state={state}
              actingSeat={actingSeat}
              onSwitchHotseatSeat={onSwitchHotseatSeat}
            />
            <Link to="/" className="btn btn-sm">
              <LogOut size={12} /> Lobby
            </Link>
          </div>
        </details>
      </div>
    </header>
  );
}
