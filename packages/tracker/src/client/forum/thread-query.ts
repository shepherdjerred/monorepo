import type { QueryOutcome } from "@shepherdjerred/loaded";
import { useQuery } from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import { z } from "zod";
import { useTRPC, useTRPCClient } from "#client/data/api.ts";
import { useCurrentActor } from "#client/data/identity.ts";
import { expiryDelay, type PostDetail } from "./data.ts";

/**
 * One forum thread for the current actor. The thread page reads it, and so
 * does the header bar, whose `<h1>` names the thread; both share one query.
 * A thread the actor cannot see, or that does not exist, is `unavailable`.
 */
export function useForumThread(identifier: string, enabled: boolean) {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const actor = useCurrentActor();
  return useQuery<QueryOutcome<PostDetail>>({
    queryKey: trpc.forum.byId.queryKey({
      id: identifier,
      viewerActorKey: actor.key,
    }),
    queryFn: async () => {
      try {
        return {
          kind: "data",
          value: await client.forum.byId.query({
            id: identifier,
            viewerActorKey: actor.key,
          }),
        };
      } catch (error) {
        const unavailable =
          error instanceof TRPCClientError &&
          z
            .object({ httpStatus: z.literal([401, 403, 404]) })
            .safeParse(error.data).success;
        if (unavailable) {
          return { kind: "unavailable", error };
        }
        throw error;
      }
    },
    enabled: enabled && identifier !== "",
    refetchInterval: ({ state }) =>
      state.data?.kind === "data"
        ? expiryDelay(
            [state.data.value],
            new Date(state.dataUpdatedAt).toISOString(),
            state.dataUpdatedAt,
          )
        : false,
  });
}

/** The open thread's title once it has loaded, for the header bar. */
export function useForumThreadTitle(
  identifier: string | undefined,
  enabled: boolean,
): string | undefined {
  const thread = useForumThread(identifier ?? "", enabled);
  return thread.data?.kind === "data" ? thread.data.value.title : undefined;
}
