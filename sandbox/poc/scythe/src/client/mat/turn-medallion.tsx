import { useId } from "react";
import {
  ArrowBigRight,
  ArrowRightLeft,
  Columns3,
  Compass,
  Factory,
  Flag,
  Footprints,
  History,
  Hourglass,
  MapPin,
  ScrollText,
  Swords,
} from "lucide-react";
import { useBoardInteraction } from "#client/app/board-interaction.ts";
import { useAssets } from "#client/app/asset-context.tsx";
import { useUiSelector } from "#client/app/ui-store.ts";
import { PLAYER_MATS } from "#engine/data/player-mats.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type { TurnAvailability } from "./turn-availability.ts";
import { combatDecision } from "./turn-status.ts";

type Props = {
  readonly state: ViewerGameState;
  readonly seat: number;
  readonly flags: TurnAvailability;
  readonly isReplayMode: boolean;
  readonly isMutating: boolean;
  readonly onCommand: (cmd: ScytheCommand) => void;
  readonly onPlaySfx: (key: string) => void;
};

type Prompt = {
  readonly label: string;
  readonly icon: typeof Compass;
  readonly art?: string;
};

function topPrompt(state: ViewerGameState, boardPrompt: Prompt | null): Prompt {
  const section = state.turn.selectedSectionIndex;
  if (section === null) return { label: "Choose a column", icon: Columns3 };
  if (boardPrompt !== null) return boardPrompt;
  if (section === "factory")
    return { label: "Use factory card", icon: Factory, art: "factory" };
  const player = state.players[state.turn.activeSeat];
  if (!player) throw new Error("Missing active player");
  const action = PLAYER_MATS[player.playerMat].sections[section]?.top.action;
  if (action === undefined) throw new Error("Missing selected mat section");
  const labels = {
    move_gain: "Move or gain",
    bolster: "Bolster",
    trade: "Trade",
    produce: "Produce",
  };
  const art = {
    move_gain: "move",
    bolster: "power",
    trade: "trade_wheel",
    produce: "worker",
  }[action];
  return { label: labels[action], icon: Compass, art };
}

function requiredPrompt(
  { state, seat, isReplayMode, flags }: Props,
  boardPrompt: Prompt | null,
): Prompt {
  if (isReplayMode) return { label: "Turn history", icon: History };
  if (state.phase === "game_over")
    return { label: "Game complete", icon: Flag };
  const viewer = state.config.hotseatMode ? seat : state.viewerSeat;
  if (state.turn.activeCombat !== null) {
    const decision = combatDecision(state, viewer);
    return {
      label: decision?.label ?? "Combat in progress",
      icon: decision?.waiting === true ? Hourglass : Swords,
    };
  }
  if (!flags.isActiveSeat) {
    return waitingPrompt(state, viewer);
  }
  const { turn } = state;
  if (turn.pendingCombats.length > 0)
    return { label: "Choose a battle", icon: Swords };
  if (turn.pendingEncounter !== null)
    return { label: "Resolve encounter", icon: ScrollText, art: "encounter" };
  if (turn.pendingFactoryClaim)
    return { label: "Choose factory card", icon: Factory, art: "factory" };
  if (turn.topRowCompleted && turn.overlapPriorSeat !== null)
    return { label: "Awaiting handoff", icon: Hourglass };
  return topPrompt(state, boardPrompt);
}

function waitingPrompt(state: ViewerGameState, viewer: number | null): Prompt {
  const active = state.players[state.turn.activeSeat];
  if (active?.aiDifficulty != null)
    return { label: "AI turn", icon: Hourglass };
  return {
    label: viewer === null ? "Watching" : "Opponent’s turn",
    icon: Hourglass,
  };
}

function useMapPrompt(): Prompt | null {
  const { moving, picker } = useBoardInteraction();
  const selected = useUiSelector((s) => s.context.selectedUnitId);
  const hasMoves = useUiSelector((s) => s.context.pendingMoveSteps.length > 0);
  if (moving) {
    if (selected !== null)
      return { label: "Choose a destination", icon: MapPin, art: "move" };
    return {
      label: hasMoves ? "Review moves" : "Move units",
      icon: Footprints,
      art: "move",
    };
  }
  if (picker?.label === "Choose production territories")
    return { label: "Choose territories", icon: MapPin, art: "worker" };
  if (picker?.label === "Place goods")
    return { label: "Place goods", icon: MapPin, art: "trade_wheel" };
  return null;
}

export function TurnMedallion(props: Props) {
  const { flags, seat, isMutating, onCommand, onPlaySfx } = props;
  const boardPrompt = useMapPrompt();
  const descriptionId = useId();
  const status: Prompt = flags.canEndTurn
    ? {
        label: flags.isOverlapPrior ? "Finish handoff" : "End Turn",
        icon: ArrowBigRight,
      }
    : requiredPrompt(props, boardPrompt);
  const Icon = status.icon;
  const { getAssetUrl } = useAssets();
  const art =
    status.art === undefined
      ? null
      : getAssetUrl("icons/" + status.art, "standard");
  const face = (
    <>
      {art === null ? (
        <Icon aria-hidden="true" className="turn-medallion-icon" />
      ) : (
        <img className="turn-medallion-icon" alt="" src={art} />
      )}
      <span className="turn-medallion-label">{status.label}</span>
    </>
  );
  return (
    <>
      {flags.canOverlap && (
        <button
          type="button"
          className="turn-handoff"
          disabled={isMutating}
          onClick={() => {
            onCommand({ type: "HAND_OFF_OVERLAP", seatIndex: seat });
          }}
        >
          <ArrowRightLeft aria-hidden="true" /> Hand off turn
        </button>
      )}
      <div className="turn-medallion-seat" aria-live="polite">
        {flags.canEndTurn ? (
          <button
            className="turn-medallion is-ready"
            type="button"
            disabled={isMutating}
            aria-describedby={descriptionId}
            onClick={() => {
              onPlaySfx("sfx_turn_end");
              onCommand({ type: "END_TURN", seatIndex: seat });
            }}
          >
            {face}
          </button>
        ) : (
          <div className="turn-medallion">{face}</div>
        )}
        {flags.canEndTurn && (
          <span id={descriptionId} className="visually-hidden">
            {flags.isOverlapPrior
              ? "Close the handoff and skip your remaining bottom action."
              : "Pass play to the next player."}
          </span>
        )}
      </div>
    </>
  );
}
