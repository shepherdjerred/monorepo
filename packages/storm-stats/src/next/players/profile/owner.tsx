/**
 * Your own friends and connection history. The forum checks who is signed in
 * and reads them from the private listener; this site's listeners have neither.
 */
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { Panel } from "@shepherdjerred/storm-theme/react";
import {
  CO_PLAY_DAYS,
  FRIEND_SNAPSHOT_MAX_AGE_MS,
  OwnerSocialResponseSchema,
  type OwnerSocialResponse,
} from "@shepherdjerred/storm-stats/shared/player-history.ts";
import { OwnerConnectionResponseSchema } from "@shepherdjerred/storm-stats/shared/owner-connection.ts";
import { displayPlayerName } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import {
  fetchForum,
  useForumViewer,
} from "@shepherdjerred/storm-stats/web/forum.ts";
import {
  formatDateTime,
  formatDurationMs,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { ConnectionHistory } from "./connection.tsx";
import { ProfileTable } from "./parts.tsx";

/** The signed-in viewer and their own player, only while that is certain. */
export function useOwner() {
  const forum = useForumViewer();
  const sure = !forum.isError && !forum.isPaused && !forum.isFetching;
  const viewer = sure ? (forum.data?.viewer ?? null) : null;
  return {
    checking: forum.isFetching,
    viewer,
    player: viewer === null ? null : (forum.data?.linkedPlayer ?? null),
  };
}

/**
 * A private answer: never kept after you leave, never shown from before. The
 * viewer's id is in the key and must come back with the reply.
 */
function usePrivate<T>(
  resource: "social" | "connection",
  viewerId: number,
  uuid: string,
  schema: z.ZodType<T>,
) {
  const query = useQuery({
    queryKey: ["storm-owner", resource, viewerId, uuid],
    queryFn: async ({ signal }) => {
      const askedAt = Date.now();
      const reply = await fetchForum(
        resource,
        z.object({ viewerId: z.literal(viewerId), [resource]: schema }),
        signal,
      );
      return { askedAt, value: schema.parse(reply[resource]) };
    },
    gcTime: 0,
    staleTime: 0,
    networkMode: "always",
    retry: false,
    refetchOnWindowFocus: true,
    refetchInterval: 60_000,
  });
  // A failed check must not leave the last answer on screen.
  return {
    answer: query.isError || query.isPaused ? undefined : query.data,
    checking: query.isFetching,
    failed: query.isError || query.isPaused,
  };
}

/** True until `at`, and false in a tab that isn't being looked at. */
function useBefore(at: number): boolean {
  return useSyncExternalStore(
    (changed) => {
      const timer = setTimeout(changed, Math.max(0, at - Date.now()));
      document.addEventListener("visibilitychange", changed);
      return () => {
        clearTimeout(timer);
        document.removeEventListener("visibilitychange", changed);
      };
    },
    () => !document.hidden && Date.now() < at,
  );
}

function FriendList({ social }: { readonly social: OwnerSocialResponse }) {
  return (
    <>
      <p>
        Only you can see this. Shared time counts recorded visits to the same
        world while friends over the last {CO_PLAY_DAYS} days, including time
        away. Updated {formatDateTime(social.updatedAt)}.
      </p>
      <ProfileTable
        title="My friends"
        columns={{
          headers: ["Friend", "Friends since", "Shared time", "Last together"],
          numbers: ["Shared time"],
        }}
        empty="No mutual friendships to show yet."
        rows={social.friends.map((friend) => ({
          key: friend.uuid,
          cells: [
            friend.name === null ? (
              "Unknown player"
            ) : (
              <SiteLink key="friend" href={`/player/${friend.uuid}`}>
                {displayPlayerName(friend.name, friend.uuid)}
              </SiteLink>
            ),
            formatDateTime(friend.since),
            formatDurationMs(friend.sharedMs),
            formatDateTime(friend.lastTogether),
          ],
        }))}
      />
    </>
  );
}

function Friends({ viewerId, uuid }: { viewerId: number; uuid: string }) {
  const { answer, checking, failed } = usePrivate(
    "social",
    viewerId,
    uuid,
    OwnerSocialResponseSchema,
  );
  // The server's own ages, so the two clocks needn't agree.
  const expiresAt =
    answer === undefined
      ? 0
      : answer.askedAt +
        FRIEND_SNAPSHOT_MAX_AGE_MS -
        (Date.parse(answer.value.checkedAt) -
          Date.parse(answer.value.updatedAt));
  const fresh = useBefore(expiresAt);
  if (checking) return <p role="status">Checking your friends list…</p>;
  if (failed || answer === undefined || answer.value.uuid !== uuid)
    return (
      <p role="alert">
        Couldn’t check your friends list. Check your forum account and try
        again.
      </p>
    );
  if (!fresh)
    return (
      <p role="status">
        This list is out of date. Reload the page to check again.
      </p>
    );
  return <FriendList social={answer.value} />;
}

function Connection({ viewerId, uuid }: { viewerId: number; uuid: string }) {
  const [selected, select] = useState<string | null>(null);
  const { answer, checking, failed } = usePrivate(
    "connection",
    viewerId,
    uuid,
    OwnerConnectionResponseSchema,
  );
  if (checking && answer === undefined)
    return <p role="status">Checking your connection history…</p>;
  if (failed || answer === undefined || answer.value.uuid !== uuid)
    return (
      <p role="alert">
        Couldn’t check your connection history. Check your forum account and try
        again.
      </p>
    );
  return (
    <ConnectionHistory
      visits={answer.value.visits}
      selected={selected}
      onSelect={select}
    />
  );
}

export function OwnerSection({
  tab,
  uuid,
}: {
  readonly tab: "friends" | "connection";
  readonly uuid: string;
}): ReactNode {
  const { checking, viewer, player } = useOwner();
  const what =
    tab === "friends" ? "friends and time together" : "connection history";
  let content: ReactNode;
  if (viewer !== null && player?.uuid === uuid) {
    const Private = tab === "friends" ? Friends : Connection;
    content = <Private key={viewer.id} viewerId={viewer.id} uuid={uuid} />;
  } else if (checking) {
    content = <p role="status">Checking your forum account…</p>;
  } else {
    content = (
      <p>
        Sign in to your linked forum account to see your own {what}.{" "}
        <SiteLink href="/players">Find your page</SiteLink>
      </p>
    );
  }
  return (
    <Panel variant="minor" title={tab === "friends" ? "Friends" : "Connection"}>
      {content}
    </Panel>
  );
}
