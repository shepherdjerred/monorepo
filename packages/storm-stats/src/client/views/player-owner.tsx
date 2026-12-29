import { Loaded, type QueryOutcome } from "@shepherdjerred/loaded";
import { useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { fetchForum } from "@shepherdjerred/storm-stats/client/api.ts";
import { renderQueryGate } from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import { SpaLink } from "@shepherdjerred/storm-stats/client/components/spa-link.tsx";
import {
  formatDateTime,
  formatDurationMs,
} from "@shepherdjerred/storm-stats/client/format.ts";
import { playerProfilePath } from "@shepherdjerred/storm-stats/client/router.ts";
import {
  CO_PLAY_DAYS,
  FRIEND_SNAPSHOT_MAX_AGE_MS,
  OwnerSocialResponseSchema,
  type OwnerSocialResponse,
} from "@shepherdjerred/storm-stats/shared/player-history.ts";
import { displayPlayerName } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import {
  OwnerConnectionResponseSchema,
  type OwnerConnectionResponse,
} from "@shepherdjerred/storm-stats/shared/owner-connection.ts";
import { ConnectionHistory } from "./player-connection.tsx";
import { useForumViewer } from "./moderation-view.tsx";
import { row, TablePanel } from "./player-profile-panels.tsx";

type ForumViewer = ReturnType<typeof useForumViewer>;

export function verifiedPlayer(viewer: ForumViewer) {
  if (
    viewer.isError ||
    viewer.isPaused ||
    viewer.isFetching ||
    !viewer.data?.viewer
  )
    return null;
  return viewer.data.linkedPlayer ?? null;
}

export function FindMyPlayer() {
  const viewer = useForumViewer();
  const player = verifiedPlayer(viewer);
  if (viewer.isFetching)
    return <span className="panel-subtitle">Checking forum link…</span>;
  if (player !== null) {
    return (
      <div className="form-actions">
        <SpaLink
          className="btn btn-primary"
          href={playerProfilePath(player.uuid)}
        >
          My stats · {displayPlayerName(player.name, player.uuid)}
        </SpaLink>
        <SpaLink
          className="btn"
          href={playerProfilePath(player.uuid, "friends")}
        >
          My friends
        </SpaLink>
        <SpaLink
          className="btn"
          href={playerProfilePath(player.uuid, "connection")}
        >
          My connection
        </SpaLink>
      </div>
    );
  }
  return (
    <details>
      <summary>Find me</summary>
      {viewer.isError || viewer.isPaused ? (
        <p>
          Couldn’t check your forum link.{" "}
          <button
            className="btn"
            type="button"
            onClick={() => {
              void viewer.refetch();
            }}
          >
            Retry
          </button>
        </p>
      ) : null}
      <p>
        Search below for your Minecraft name, or sign in on the{" "}
        <a href="https://ts-mc.net/">forums</a> and choose{" "}
        <strong>Link Minecraft</strong> in your account menu. Redeem the code in
        game with <code>/forum link &lt;code&gt;</code> to see your profile and
        private friends list and connection history here.
      </p>
    </details>
  );
}

type SocialSnapshot = OwnerSocialResponse & { readonly expiresAt: number };

const privateQueryDefaults = {
  gcTime: 0,
  networkMode: "always",
  staleTime: 0,
  retry: false,
  refetchOnWindowFocus: true,
  refetchInterval: 60_000,
} as const;

export function ownerQueryOptions(viewerId: number, uuid: string) {
  return {
    ...privateQueryDefaults,
    queryKey: ["storm-owner-social", viewerId, uuid],
    queryFn: async ({
      signal,
    }: {
      readonly signal: AbortSignal;
    }): Promise<QueryOutcome<SocialSnapshot>> => {
      const requestedAt = Date.now();
      // The UUID and forum ID only scope the local cache. The forum selects
      // the linked UUID, and both IDs must still match when the reply arrives.
      try {
        const result = await fetchForum(
          "social",
          z.object({
            viewerId: z.literal(viewerId),
            social: OwnerSocialResponseSchema,
          }),
          signal,
        );
        if (result.social.uuid === uuid) {
          // Use the server's snapshot age, accounting for request time
          // without assuming that the browser and server clocks match.
          const age =
            Date.parse(result.social.checkedAt) -
            Date.parse(result.social.updatedAt);
          const expiresAt = requestedAt + FRIEND_SNAPSHOT_MAX_AGE_MS - age;
          if (age < 0 || expiresAt <= Date.now())
            throw new Error("Stale friendship snapshot");
          return { kind: "data", value: { ...result.social, expiresAt } };
        }
      } catch {
        // Replace the previous private response in the cache immediately.
        return {
          kind: "unavailable",
          error: new Error(
            "Could not verify your current friends list. Check your forum account and try again.",
          ),
        };
      }
      return {
        kind: "unavailable",
        error: new Error("Your linked account changed. Refresh this page."),
      };
    },
  };
}

export function connectionQueryOptions(viewerId: number, uuid: string) {
  return {
    ...privateQueryDefaults,
    queryKey: ["storm-owner-connection", viewerId, uuid],
    queryFn: async ({
      signal,
    }: {
      readonly signal: AbortSignal;
    }): Promise<QueryOutcome<OwnerConnectionResponse>> => {
      try {
        const { connection } = await fetchForum(
          "connection",
          z.object({
            viewerId: z.literal(viewerId),
            connection: OwnerConnectionResponseSchema.extend({
              uuid: z.literal(uuid),
            }),
          }),
          signal,
        );
        return { kind: "data", value: connection };
      } catch {
        // Authorization and history are checked together. A failed refresh
        // cannot establish ownership, so retire the previous result.
        return {
          kind: "unavailable",
          error: new Error(
            "Could not verify your connection history. Check your forum account and try again.",
          ),
        };
      }
    },
  };
}

function useFreshSnapshot(expiresAt: number | undefined) {
  return useSyncExternalStore(
    (notify) => {
      const timeout =
        expiresAt === undefined
          ? undefined
          : globalThis.setTimeout(notify, Math.max(0, expiresAt - Date.now()));
      document.addEventListener("visibilitychange", notify);
      return () => {
        globalThis.clearTimeout(timeout);
        document.removeEventListener("visibilitychange", notify);
      };
    },
    () => expiresAt !== undefined && !document.hidden && Date.now() < expiresAt,
    () => false,
  );
}

function MyFriends({
  viewerId,
  uuid,
}: {
  readonly viewerId: number;
  readonly uuid: string;
}) {
  const query = useQuery(ownerQueryOptions(viewerId, uuid));
  const fresh = useFreshSnapshot(
    query.data?.kind === "data" ? query.data.value.expiresAt : undefined,
  );
  if (query.isFetching || query.isPaused)
    return <p role="status">Verifying your friends list…</p>;
  if (!fresh && query.data?.kind === "data" && !query.isError) {
    return (
      <p role="status">
        This snapshot has expired.{" "}
        <button
          type="button"
          className="btn"
          onClick={() => {
            void query.refetch();
          }}
        >
          Check again
        </button>
      </p>
    );
  }
  return renderQueryGate(
    {
      state: Loaded.strict(Loaded.fromQueryOutcome(query)),
      refetch: () => {
        void query.refetch();
      },
    },
    "Checking friendships…",
    (data) => (
      <TablePanel
        title="My friends"
        subtitle={
          <>
            Only you can see this. Shared time counts recorded visits to the
            same world while friends over the last {CO_PLAY_DAYS} days,
            including AFK time. Updated {formatDateTime(data.updatedAt)}.
          </>
        }
        headers={["Friend", "Friends since", "Shared time", "Last together"]}
        emptyText="No mutual friendships to show yet."
        rows={data.friends.map((friend) =>
          row(
            friend.uuid,
            friend.name === null ? (
              "Unknown player"
            ) : (
              <SpaLink href={playerProfilePath(friend.uuid)}>
                {displayPlayerName(friend.name, friend.uuid)}
              </SpaLink>
            ),
            [
              formatDateTime(friend.since),
              formatDurationMs(friend.sharedMs),
              friend.lastTogether === null
                ? "—"
                : formatDateTime(friend.lastTogether),
            ],
          ),
        )}
      />
    ),
  );
}

function MyConnection({
  viewerId,
  uuid,
  selected,
  onSelect,
}: {
  readonly viewerId: number;
  readonly uuid: string;
  readonly selected: string | null;
  readonly onSelect: (id: string) => void;
}) {
  const query = useQuery(connectionQueryOptions(viewerId, uuid));
  if (query.isFetching || query.isPaused)
    return <p role="status">Verifying your connection history…</p>;
  return renderQueryGate(
    {
      state: Loaded.strict(Loaded.fromQueryOutcome(query)),
      refetch: () => {
        void query.refetch();
      },
    },
    "Checking connection history…",
    (data) => (
      <ConnectionHistory data={data} selected={selected} onSelect={onSelect} />
    ),
  );
}

function subscribeVisibility(notify: () => void) {
  document.addEventListener("visibilitychange", notify);
  return () => {
    document.removeEventListener("visibilitychange", notify);
  };
}

export function PlayerOwnerPanel({
  forum,
  uuid,
  tab,
}: {
  readonly forum: ForumViewer;
  readonly uuid: string;
  readonly tab: "friends" | "connection";
}) {
  // Preserve only the already-public visit ID while the forum link is rechecked.
  const [selected, select] = useState<string | null>(null);
  const visible = useSyncExternalStore(
    subscribeVisibility,
    () => !document.hidden,
    () => false,
  );
  if (!visible || forum.isFetching)
    return <p role="status">Verifying your forum account…</p>;
  const viewer = forum.data?.viewer;
  if (
    viewer === undefined ||
    viewer === null ||
    verifiedPlayer(forum)?.uuid !== uuid
  ) {
    return (
      <p>
        Sign in to your linked forum account to view your own{" "}
        {tab === "friends" ? "friends and time together" : "connection history"}
        . <SpaLink href="/players">Find my profile</SpaLink>
      </p>
    );
  }
  return tab === "friends" ? (
    <MyFriends key={viewer.id} viewerId={viewer.id} uuid={uuid} />
  ) : (
    <MyConnection
      key={viewer.id}
      viewerId={viewer.id}
      uuid={uuid}
      selected={selected}
      onSelect={select}
    />
  );
}
