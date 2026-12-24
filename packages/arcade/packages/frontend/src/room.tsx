import type { ReactNode } from "react";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useMutation } from "@tanstack/react-query";
import type { GameId } from "@arcade/common/catalog.ts";
import type { Stats } from "@arcade/common/stats.ts";
import {
  useMe,
  signIn,
  useSignOut,
} from "@shepherdjerred/discord-plays-web/session/me.ts";
import { useRoom, useStats, SessionConflict } from "./session.ts";
import {
  PlayStage,
  RoomControls,
  RoomSeats,
  RoomController,
  GoalForm,
} from "./room-controls.tsx";
import { Statistics } from "./stats.tsx";
import { LoadError } from "./ui/load-status.tsx";

/** Transport and authority are shared; each game owns its complete presentation. */
export function useGameRoom(guildId: string, gameId: GameId) {
  const connection = useRoom(guildId, gameId);
  const { me } = useMe();
  const signOut = useSignOut(connection.socket);
  const statsQuery = useStats(guildId, gameId);
  const stats: Loaded<Stats> = Loaded.fromQuery(statsQuery);
  const command = useMutation({
    mutationFn: (work: () => Promise<void>) => work(),
  });
  const action = async (work: () => Promise<void>) => {
    try {
      await command.mutateAsync(work);
    } catch {
      // RoomNotice renders the mutation error.
    }
  };
  const room = Loaded.getOrElse(connection.snapshot, null);
  const session = room?.session ?? null;
  const conflict =
    command.error instanceof SessionConflict ? command.error.session : null;
  return {
    gameId,
    guildId,
    connection,
    room,
    session,
    access:
      connection.access?.sessionId === session?.id ? connection.access : null,
    me,
    stats: Loaded.getOrElse(stats, undefined),
    statsState: stats,
    refreshStats: () => {
      void statsQuery.refetch();
    },
    notice: command.error?.message ?? connection.error ?? room?.error ?? null,
    occupiedRoom:
      conflict === null
        ? null
        : `/servers/${conflict.guildId}/games/${conflict.gameId}`,
    busy: command.isPending,
    action,
    signOut: () => action(signOut),
  };
}

export type GameRoomModel = ReturnType<typeof useGameRoom>;

export function RoomAccount({ model }: { readonly model: GameRoomModel }) {
  return (
    <div className="account">
      {model.me.signedIn ? (
        <>
          <span>{model.me.user.name}</span>
          <button
            type="button"
            disabled={model.busy}
            onClick={() => void model.signOut()}
          >
            Sign out
          </button>
        </>
      ) : (
        <button type="button" onClick={signIn}>
          Sign in with Discord
        </button>
      )}
    </div>
  );
}

export function RoomStatus({ model }: { readonly model: GameRoomModel }) {
  const stage = model.connection.snapshot.status;
  const status = {
    loading: "CONNECTING",
    error: "ROOM UNAVAILABLE",
    degraded: "RECONNECTING",
    done:
      model.session?.phase === "running"
        ? "GAME IN PROGRESS"
        : (model.session?.phase.toUpperCase() ?? "READY TO PLAY"),
  }[stage];
  return (
    <span
      className={`connection-status ${model.connection.connected ? "connected" : ""}`}
      role="status"
    >
      <i aria-hidden="true" />
      {status}
    </span>
  );
}

export function RoomNotice({ model }: { readonly model: GameRoomModel }) {
  const room = model.connection.snapshot;
  const stats = model.statsState;
  return (
    <>
      {model.notice !== null && (
        <p role="alert" className="notice">
          {model.notice}
          {model.occupiedRoom !== null && (
            <>
              {" "}
              <a href={model.occupiedRoom}>Open the active game →</a>
            </>
          )}
        </p>
      )}
      {room.status === "degraded" && (
        <p role="status" className="notice">
          {Loaded.messageOf(room.errors[0].error)}
        </p>
      )}
      {model.gameId === "emerald" && stats.status === "error" && (
        <LoadError
          message={Loaded.messageOf(stats.errors[0].error)}
          retry={model.refreshStats}
          fetching={stats.fetching}
        />
      )}
      {model.gameId === "emerald" && stats.status === "degraded" && (
        <p role="status" className="notice">
          Could not refresh the adventure journal. Showing the last available
          records.
        </p>
      )}
    </>
  );
}

export function GameStage({
  model,
  art,
}: {
  readonly model: GameRoomModel;
  readonly art: ReactNode;
}) {
  return (
    <LoadingBlock
      values={{ room: model.connection.snapshot }}
      fallback={<p className="empty">Connecting to the room…</p>}
      renderError={([{ error }]) => (
        <LoadError
          message={Loaded.messageOf(error)}
          fetching={model.connection.snapshot.fetching}
          retry={model.connection.reconnect}
        />
      )}
    >
      {({ room }) => (
        <PlayStage
          gameId={model.gameId}
          guildId={model.guildId}
          connection={model.connection}
          session={room.session}
          access={model.access}
          signedIn={model.me.signedIn}
          busy={model.busy}
          action={model.action}
          art={art}
        />
      )}
    </LoadingBlock>
  );
}

export function GameControls({ model }: { readonly model: GameRoomModel }) {
  return model.room === null ? null : (
    <RoomControls
      connection={model.connection}
      room={model.room}
      access={model.access}
    />
  );
}

export function GameSeats({ model }: { readonly model: GameRoomModel }) {
  return model.room === null ? null : (
    <RoomSeats
      connection={model.connection}
      room={model.room}
      access={model.access}
    />
  );
}

export function GameController({ model }: { readonly model: GameRoomModel }) {
  return model.room === null ? null : (
    <RoomController
      connection={model.connection}
      room={model.room}
      access={model.access}
    />
  );
}

export function GameRecords({ model }: { readonly model: GameRoomModel }) {
  return (
    <Statistics
      guildId={model.guildId}
      gameId={model.gameId}
      viewerId={model.me.signedIn ? model.me.user.discordId : undefined}
    />
  );
}

export function AdventureGoal({ model }: { readonly model: GameRoomModel }) {
  return model.connection.connected &&
    model.session !== null &&
    model.me.signedIn &&
    model.session.startedByUserId === model.me.user.discordId ? (
    <GoalForm
      sessionId={model.session.id}
      busy={model.busy}
      action={model.action}
    />
  ) : null;
}
