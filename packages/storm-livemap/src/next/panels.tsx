import { Avatar } from "@base-ui/react/avatar";
import { useState, type ReactNode, type RefObject } from "react";
import type { OnlinePlayer } from "#src/engine/livemap-contract.ts";
import { getStormWorldName } from "#src/worlds/storm-worlds.ts";

/** One of the stack of panels on the right, which opens and closes. */
export function DockPanel({
  title,
  startsOpen = false,
  children,
}: {
  readonly title: string;
  readonly startsOpen?: boolean;
  readonly children: ReactNode;
}): React.JSX.Element {
  // Only the first value counts; the browser keeps it from there.
  const [open] = useState(startsOpen);
  return (
    <details className="lmPanel stormSiteBlock" open={open}>
      <summary className="lmSummary stormSiteBlockHeader">
        <h2 className="lmPanelTitle">{title}</h2>
      </summary>
      {children}
    </details>
  );
}

/** A player's head, or their initial until it loads. */
export function Head({
  player,
}: {
  readonly player: OnlinePlayer;
}): React.JSX.Element {
  return (
    <Avatar.Root className="lmHead" aria-hidden="true">
      <Avatar.Image
        className="lmHeadPicture"
        src={player.headUrl}
        alt=""
        width={24}
        height={24}
      />
      <Avatar.Fallback>{player.name.slice(0, 1)}</Avatar.Fallback>
    </Avatar.Root>
  );
}

function PlayerRow({
  player,
  following,
  onFollow,
  onStopFollowing,
}: {
  readonly player: OnlinePlayer;
  readonly following: boolean;
  readonly onFollow: (player: OnlinePlayer) => void;
  readonly onStopFollowing: () => void;
}): React.JSX.Element {
  return (
    <li className="lmPlayer">
      <Head player={player} />
      <div className="lmPlayerName">
        <strong>{player.name}</strong>
        <span className="lmMuted">
          {player.mapId === null
            ? "Another world"
            : getStormWorldName(player.mapId)}
        </span>
      </div>
      <button
        type="button"
        className="lmTextButton"
        aria-pressed={following}
        aria-label={`Follow ${player.name}`}
        onClick={() => {
          if (following) {
            onStopFollowing();
          } else {
            onFollow(player);
          }
        }}
      >
        {following ? "Following" : "Follow"}
      </button>
      <a
        className="lmLink"
        href={`https://stats.ts-mc.net/player/${encodeURIComponent(player.uuid)}`}
        aria-label={`${player.name}'s stats`}
      >
        Stats
      </a>
    </li>
  );
}

/** Who is online, and which of them the visitor is. */
export function PlayersList({
  players,
  followingPlayerUuid,
  rememberedName,
  nameInputRef,
  onFollowPlayer,
  onStopFollowing,
  onRememberPlayer,
}: {
  readonly players: readonly OnlinePlayer[];
  readonly followingPlayerUuid: string | null;
  readonly rememberedName: string;
  readonly nameInputRef: RefObject<HTMLInputElement | null>;
  readonly onFollowPlayer: (player: OnlinePlayer) => void;
  readonly onStopFollowing: () => void;
  readonly onRememberPlayer: (identity: {
    readonly uuid?: string;
    readonly name: string;
  }) => void;
}): React.JSX.Element {
  const saveName = (form: FormData) => {
    const typed = form.get("name");
    const name = typeof typed === "string" ? typed.trim() : "";
    if (name === "") {
      return;
    }
    const online = players.find(
      (player) => player.name.toLowerCase() === name.toLowerCase(),
    );
    onRememberPlayer(
      online === undefined
        ? { name }
        : { uuid: online.uuid, name: online.name },
    );
  };
  return (
    <>
      {players.length === 0 ? (
        <p className="lmNote">Nobody is online right now.</p>
      ) : (
        <ul className="lmPlayers">
          {players.map((player) => (
            <PlayerRow
              key={player.uuid}
              player={player}
              following={player.uuid === followingPlayerUuid}
              onFollow={onFollowPlayer}
              onStopFollowing={onStopFollowing}
            />
          ))}
        </ul>
      )}
      <form
        className="lmIdentity"
        onSubmit={(event) => {
          event.preventDefault();
          saveName(new FormData(event.currentTarget));
        }}
      >
        <label className="lmIdentityName">
          <span className="lmMuted">Your Minecraft name, for Find me</span>
          <input
            ref={nameInputRef}
            name="name"
            type="text"
            className="lmInput"
            autoComplete="off"
            spellCheck={false}
            defaultValue={rememberedName}
          />
        </label>
        <button type="submit" className="lmButton lmButtonPrimary">
          Save
        </button>
      </form>
    </>
  );
}

export function About({
  engineVersion,
}: {
  readonly engineVersion: string | null;
}): React.JSX.Element {
  return (
    <div className="lmPanelBody">
      <p className="lmText">
        Not an official Minecraft product. Not approved by or associated with
        Mojang or Microsoft.
      </p>
      <p className="lmText">
        Map drawn by{" "}
        <a className="lmLink" href="https://bluemap.bluecolored.de/">
          {engineVersion === null ? "BlueMap" : `BlueMap ${engineVersion}`}
        </a>
        .
      </p>
      <p className="lmText">
        <a className="lmLink" href="https://docs.ts-mc.net/survival/livemap/">
          LiveMap guide
        </a>
      </p>
      <p className="lmText">
        This is a preview of the new LiveMap.{" "}
        <a className="lmLink" href="./">
          Use the current design
        </a>
      </p>
    </div>
  );
}
