import { X } from "lucide-react";
import type { OnlinePlayer, ViewMode } from "#src/engine/bluemap-contract.ts";

export type StatusBannerProps = {
  readonly followingPlayerName: string | null;
  readonly viewMode: ViewMode;
  readonly centeredPlayer: OnlinePlayer | null;
  readonly disambiguationPlayers: readonly OnlinePlayer[];
  readonly onStopFollowing: () => void;
  readonly onFollowPlayer: (player: OnlinePlayer) => void;
  readonly onNotMe: () => void;
  readonly onChooseDisambiguated: (player: OnlinePlayer) => void;
  readonly onDismissBanner: () => void;
  readonly onExitFreeFlight: () => void;
};

export function StatusBanner({
  followingPlayerName,
  viewMode,
  centeredPlayer,
  disambiguationPlayers,
  onStopFollowing,
  onFollowPlayer,
  onNotMe,
  onChooseDisambiguated,
  onDismissBanner,
  onExitFreeFlight,
}: StatusBannerProps): React.JSX.Element | null {
  if (followingPlayerName !== null) {
    return (
      <div
        className="c-locate-banner hud-glass"
        role="status"
        aria-live="polite"
      >
        <span className="c-live-dot" aria-hidden="true" />
        <span>
          Following <strong>{followingPlayerName}</strong>
        </span>
        <span className="c-banner-meta">· auto-switches worlds</span>
        <button
          type="button"
          className="c-banner-btn"
          onClick={onStopFollowing}
        >
          Stop
        </button>
      </div>
    );
  }

  if (viewMode === "free") {
    return (
      <div
        className="c-locate-banner hud-glass"
        role="status"
        aria-live="polite"
      >
        <span>
          Free Flight: <strong>WASD</strong> move · <strong>Space/Shift</strong>{" "}
          height
        </span>
        <button
          type="button"
          className="c-banner-btn primary"
          onClick={onExitFreeFlight}
        >
          3D
        </button>
      </div>
    );
  }

  if (centeredPlayer !== null) {
    return (
      <div
        className="c-locate-banner hud-glass"
        role="status"
        aria-live="polite"
      >
        <span className="c-live-dot" aria-hidden="true" />
        <span>
          Centered on <strong>{centeredPlayer.name}</strong>
        </span>
        <button
          type="button"
          className="c-banner-btn primary"
          onClick={() => {
            onFollowPlayer(centeredPlayer);
          }}
        >
          Follow Live
        </button>
        <button type="button" className="c-banner-btn ghost" onClick={onNotMe}>
          Not me
        </button>
      </div>
    );
  }

  if (disambiguationPlayers.length >= 2) {
    return (
      <div
        className="c-locate-banner hud-glass"
        role="status"
        aria-live="polite"
      >
        <span className="c-live-dot" aria-hidden="true" />
        <span>Choose your player:</span>
        {disambiguationPlayers.slice(0, 4).map((player, index) => (
          <button
            key={player.uuid}
            type="button"
            className={`c-banner-btn${index === 0 ? " primary" : ""}`}
            onClick={() => {
              onChooseDisambiguated(player);
            }}
          >
            {player.name}
          </button>
        ))}
        <button
          type="button"
          className="c-banner-btn ghost"
          aria-label="Dismiss player prompt"
          onClick={onDismissBanner}
        >
          <X size={13} aria-hidden="true" />
        </button>
      </div>
    );
  }

  return null;
}
