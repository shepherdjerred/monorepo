import { useQuery } from "@tanstack/react-query";
import { SESSION_QUERY_OPTIONS } from "#src/lib/query/session-query.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";

/** The signed-in person's Discord id, to mark them as "you" in a list. */
export function useViewerDiscordId(): string | undefined {
  const trpc = useTRPC();
  const session = useQuery(
    trpc.auth.sessionState.queryOptions(undefined, SESSION_QUERY_OPTIONS),
  );
  return session.data?.user?.discordId ?? undefined;
}
