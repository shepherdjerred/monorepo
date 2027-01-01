import { Tooltip } from "@shepherdjerred/storm-theme/react";
import { useCallback, type ReactNode } from "react";
import type {
  LiveMapEngine,
  OnlinePlayer,
  ViewMode,
} from "#src/engine/livemap-contract.ts";

type BannerProps = {
  readonly followingPlayerName: string | null;
  readonly viewMode: ViewMode;
  readonly centeredPlayer: OnlinePlayer | null;
  readonly disambiguationPlayers: readonly OnlinePlayer[];
  readonly onStopFollowing: () => void;
  readonly onStopFlying: () => void;
  readonly onFollowPlayer: (player: OnlinePlayer) => void;
  readonly onNotMe: () => void;
  readonly onChoosePlayer: (player: OnlinePlayer) => void;
  readonly onDismiss: () => void;
};

function Action({
  onClick,
  children,
}: {
  readonly onClick: () => void;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <button type="button" className="lmButton" onClick={onClick}>
      {children}
    </button>
  );
}

function bannerContent(props: BannerProps): ReactNode {
  const { followingPlayerName, centeredPlayer, disambiguationPlayers } = props;
  if (followingPlayerName !== null) {
    return (
      <>
        <span>
          Following <strong>{followingPlayerName}</strong> between worlds
        </span>
        <Action onClick={props.onStopFollowing}>Stop</Action>
      </>
    );
  }
  if (props.viewMode === "free") {
    return (
      <>
        <span>
          <strong>W A S D</strong> to fly, <strong>Space</strong> and{" "}
          <strong>Shift</strong> for height
        </span>
        <Action onClick={props.onStopFlying}>Stop</Action>
      </>
    );
  }
  if (centeredPlayer !== null) {
    return (
      <>
        <span>
          Showing <strong>{centeredPlayer.name}</strong>
        </span>
        <Action
          onClick={() => {
            props.onFollowPlayer(centeredPlayer);
          }}
        >
          Follow
        </Action>
        <Action onClick={props.onNotMe}>Not me</Action>
      </>
    );
  }
  if (disambiguationPlayers.length > 1) {
    return (
      <>
        <span>Which one is you?</span>
        {disambiguationPlayers.slice(0, 4).map((player) => (
          <Action
            key={player.uuid}
            onClick={() => {
              props.onChoosePlayer(player);
            }}
          >
            {player.name}
          </Action>
        ))}
        <Action onClick={props.onDismiss}>None</Action>
      </>
    );
  }
  return null;
}

/** What the map is doing now. Stays in the page so changes are announced. */
export function StatusBanner(props: BannerProps): React.JSX.Element {
  return (
    <div className="lmBanner" role="status">
      {bannerContent(props)}
    </div>
  );
}

export function Coordinates({
  engine,
  worldName,
  onCopy,
}: {
  readonly engine: LiveMapEngine;
  readonly worldName: string;
  readonly onCopy: (text: string) => void;
}): React.JSX.Element {
  // Written straight to the page, because the camera moves every frame.
  const showPose = useCallback(
    (element: HTMLSpanElement) =>
      engine.onCameraFrame(({ x, y, z }) => {
        element.textContent = `X ${String(Math.round(x))}  Y ${String(Math.round(y))}  Z ${String(Math.round(z))}`;
      }),
    [engine],
  );
  return (
    <Tooltip content="Copy coordinates">
      <button
        type="button"
        className="lmCoordinates"
        onClick={() => {
          const { x, y, z } = engine.getCameraPose();
          onCopy([x, y, z].map((value) => String(Math.round(value))).join(" "));
        }}
      >
        <strong>{worldName}</strong>
        <span ref={showPose} className="lmPose" />
      </button>
    </Tooltip>
  );
}

export function Toast({
  message,
}: {
  readonly message: string | null;
}): React.JSX.Element {
  return (
    <div className="lmToast" role="status">
      {message}
    </div>
  );
}
