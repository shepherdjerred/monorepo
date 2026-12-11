import { Avatar } from "@base-ui/react/avatar";
import { ExternalLink, UserCheck } from "lucide-react";
import { useState, type SyntheticEvent } from "react";
import type {
  OnlinePlayer,
  RememberedIdentity,
} from "#src/engine/bluemap-contract.ts";
import { UNKNOWN_PLAYER_NAME } from "#src/engine/player-name.ts";
import { getStormWorldMeta } from "#src/worlds/storm-worlds.ts";

export type PlayersPanelProps = {
  readonly players: readonly OnlinePlayer[];
  readonly activeMapId: string | null;
  readonly followingPlayerUuid: string | null;
  readonly detectedPlayerUuid: string | null;
  readonly rememberedIdentity: RememberedIdentity | null;
  readonly onFollowPlayer: (player: OnlinePlayer) => void;
  readonly onStopFollowing: () => void;
  readonly onRememberPlayer: (identity: {
    readonly uuid?: string;
    readonly name: string;
  }) => void;
};

function PlayerAvatar({ player }: { readonly player: OnlinePlayer }) {
  return (
    <Avatar.Root className="lm-avatar" aria-hidden="true">
      {player.headUrl === "" ? null : (
        <Avatar.Image
          className="lm-avatar-img"
          src={player.headUrl}
          alt=""
          width={26}
          height={26}
        />
      )}
      <Avatar.Fallback>{player.name.slice(0, 2).toUpperCase()}</Avatar.Fallback>
    </Avatar.Root>
  );
}

export function PlayersPanel({
  players,
  activeMapId,
  followingPlayerUuid,
  detectedPlayerUuid,
  rememberedIdentity,
  onFollowPlayer,
  onStopFollowing,
  onRememberPlayer,
}: PlayersPanelProps): React.JSX.Element {
  const [manualName, setManualName] = useState(rememberedIdentity?.name ?? "");

  const handleSaveManual = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleaned = manualName.trim();
    if (cleaned === "") {
      return;
    }
    const online = players.find(
      (p) => p.name.toLowerCase() === cleaned.toLowerCase(),
    );
    onRememberPlayer(
      online === undefined
        ? { name: cleaned }
        : { uuid: online.uuid, name: online.name },
    );
  };

  return (
    <>
      {players.length === 0 ? (
        <div className="lm-empty-note">No players online right now.</div>
      ) : (
        players.map((player) => {
          const named = player.name !== UNKNOWN_PLAYER_NAME;
          const isMe =
            detectedPlayerUuid === player.uuid ||
            rememberedIdentity?.uuid === player.uuid ||
            (named &&
              rememberedIdentity?.name.toLowerCase() ===
                player.name.toLowerCase());
          const isFollowing = followingPlayerUuid === player.uuid;
          const worldId = player.mapId ?? activeMapId;
          const worldLabel =
            player.foreign && player.mapId === null
              ? "Another world"
              : worldId === null
                ? "Online"
                : getStormWorldMeta(worldId).label;

          return (
            <div className="lm-row" key={player.uuid}>
              <div className="lm-player-cell">
                <PlayerAvatar player={player} />
                <div className="lm-player-meta">
                  <div className="lm-player-name-row">
                    <strong>{player.name}</strong>
                    {isMe ? <span className="lm-badge live">You</span> : null}
                  </div>
                  <div className="lm-muted-sub">
                    {worldLabel} · X {Math.round(player.position.x)}, Z{" "}
                    {Math.round(player.position.z)}
                  </div>
                </div>
              </div>
              <div className="lm-row-actions">
                {isMe || !named ? null : (
                  <button
                    type="button"
                    className="lm-mini-btn"
                    title={`Remember ${player.name} as me`}
                    onClick={() => {
                      onRememberPlayer({
                        uuid: player.uuid,
                        name: player.name,
                      });
                    }}
                  >
                    <UserCheck size={12} aria-hidden="true" />
                    <span>Me</span>
                  </button>
                )}
                <button
                  type="button"
                  className={`lm-mini-btn${isFollowing ? " is-active" : ""}`}
                  aria-pressed={isFollowing}
                  onClick={() => {
                    if (isFollowing) {
                      onStopFollowing();
                    } else {
                      onFollowPlayer(player);
                    }
                  }}
                >
                  {isFollowing ? "Following" : "Follow"}
                </button>
                <a
                  className="lm-mini-btn"
                  href={`https://stats.ts-mc.net/player/${encodeURIComponent(player.uuid)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`View ${player.name} on Storm Stats`}
                >
                  <span>Stats</span>
                  <ExternalLink size={11} aria-hidden="true" />
                </a>
              </div>
            </div>
          );
        })
      )}

      <form className="lm-section lm-identity-form" onSubmit={handleSaveManual}>
        <h5>Your Minecraft Username</h5>
        <div className="lm-identity-row">
          <input
            type="text"
            className="lm-input"
            aria-label="Minecraft username for Locate Me"
            placeholder="Link your username locally…"
            value={manualName}
            onChange={(event) => {
              setManualName(event.target.value);
            }}
          />
          <button type="submit" className="lm-mini-btn is-active">
            Save
          </button>
        </div>
        <div className="lm-credits">
          Run <code>/livemap</code> in-game for a direct follow link, or click{" "}
          <strong>Locate Me</strong> in the dock anytime.
        </div>
      </form>
    </>
  );
}
