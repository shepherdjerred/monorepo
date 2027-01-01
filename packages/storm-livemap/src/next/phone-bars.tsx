import {
  Box,
  ChevronDown,
  Globe,
  House,
  Layers as LayersIcon,
  Search,
  SlidersHorizontal,
  Users,
} from "lucide-react";
import type { ReactNode, RefObject } from "react";
import type { OnlinePlayer } from "#src/engine/livemap-contract.ts";
import type { Scope } from "#src/next/find.ts";
import { Head } from "#src/next/panels.tsx";

const MOST_HEADS = 4;

function Chip({
  icon,
  label,
  onClick,
  children,
}: {
  readonly icon: ReactNode;
  /** When the text doesn't say what a press does. */
  readonly label?: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <button
      type="button"
      className="lmChip"
      aria-label={label}
      onClick={onClick}
    >
      {icon}
      {children}
    </button>
  );
}

/** Opens the search, and shows who is online. It sits in the shared menu. */
export function GoBar({
  buttonRef,
  players,
  onShow,
}: {
  readonly buttonRef: RefObject<HTMLButtonElement | null>;
  readonly players: readonly OnlinePlayer[];
  readonly onShow: (scope: Scope) => void;
}): React.JSX.Element {
  return (
    <div className="lmGoBar">
      <button
        ref={buttonRef}
        type="button"
        className="lmGo"
        onClick={() => {
          onShow("all");
        }}
      >
        <Search size={18} aria-hidden="true" />
        Search the map
      </button>
      <button
        type="button"
        className="lmGoPlayers"
        onClick={() => {
          onShow("players");
        }}
      >
        <span className="stormVisuallyHidden">
          Players, {String(players.length)} online
        </span>
        {players.length === 0 ? (
          <Users size={18} aria-hidden="true" />
        ) : (
          players
            .slice(0, MOST_HEADS)
            .map((player) => <Head key={player.uuid} player={player} />)
        )}
      </button>
    </div>
  );
}

export function QuickChips({
  worldName,
  hasTowns,
  isFlat,
  onSwitchView,
  onShow,
}: {
  readonly worldName: string;
  readonly hasTowns: boolean;
  readonly isFlat: boolean;
  /** Missing where the world has only one view. */
  readonly onSwitchView?: () => void;
  readonly onShow: (scope: Scope) => void;
}): React.JSX.Element {
  return (
    <div className="lmChips" role="group" aria-label="Map">
      <Chip
        icon={<Globe size={18} aria-hidden="true" />}
        label={`World: ${worldName}`}
        onClick={() => {
          onShow("worlds");
        }}
      >
        {worldName}
        <ChevronDown size={16} aria-hidden="true" />
      </Chip>
      {onSwitchView === undefined ? null : (
        <Chip
          icon={<Box size={18} aria-hidden="true" />}
          label={isFlat ? "2D, switch to 3D" : "3D, switch to 2D"}
          onClick={onSwitchView}
        >
          {isFlat ? "2D" : "3D"}
        </Chip>
      )}
      <Chip
        icon={<LayersIcon size={18} aria-hidden="true" />}
        onClick={() => {
          onShow("layers");
        }}
      >
        Layers
      </Chip>
      {hasTowns ? (
        <Chip
          icon={<House size={18} aria-hidden="true" />}
          onClick={() => {
            onShow("towns");
          }}
        >
          Towns
        </Chip>
      ) : null}
      <Chip
        icon={<SlidersHorizontal size={18} aria-hidden="true" />}
        onClick={() => {
          onShow("view");
        }}
      >
        View
      </Chip>
    </div>
  );
}
