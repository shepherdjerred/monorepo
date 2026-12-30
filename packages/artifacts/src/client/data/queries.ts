import { skipToken, useQueries, useQuery } from "@tanstack/react-query";
import { useTRPC } from "./api.ts";

/**
 * The waiting header follows the live stream (a `waiter` change); this slow
 * poll only covers a stream that is down or a tab that missed a message.
 */
const WAITER_FALLBACK_POLL_MS = 60_000;

export function useInbox() {
  const trpc = useTRPC();
  return useQuery(trpc.inbox.list.queryOptions());
}

export function useBoard(slug: string | undefined) {
  const trpc = useTRPC();
  return useQuery(
    trpc.boards.get.queryOptions(
      slug === undefined || slug === "" ? skipToken : { slug },
    ),
  );
}

export function useBoardMentions(slug: string | undefined) {
  const trpc = useTRPC();
  return useQuery(
    trpc.boards.mentions.queryOptions(
      slug === undefined || slug === "" ? skipToken : { slug },
    ),
  );
}

export function useArtifact(id: string) {
  const trpc = useTRPC();
  return useQuery(trpc.artifacts.get.queryOptions({ id }));
}

export function useVersions(artifactId: string) {
  const trpc = useTRPC();
  return useQuery(trpc.artifacts.versions.queryOptions({ id: artifactId }));
}

export function useVersion(id: string | undefined) {
  const trpc = useTRPC();
  return useQuery(
    trpc.versions.get.queryOptions(id === undefined ? skipToken : { id }),
  );
}

export function useBoardThreads(slug: string) {
  const trpc = useTRPC();
  return useQuery(trpc.threads.list.queryOptions({ board: slug }));
}

export function useArtifactThreads(artifactId: string) {
  const trpc = useTRPC();
  return useQuery(trpc.threads.list.queryOptions({ artifactId }));
}

export function useArtifactState(artifactId: string | undefined) {
  const trpc = useTRPC();
  return useQuery(
    trpc.state.get.queryOptions(
      artifactId === undefined ? skipToken : { artifactId },
    ),
  );
}

/** Details (with the content URL) for the frames that render live. */
export function useArtifactDetails(ids: readonly string[]) {
  const trpc = useTRPC();
  return useQueries({
    queries: ids.map((id) => trpc.artifacts.get.queryOptions({ id })),
  });
}

export function useWaiters(scope: { board?: string; artifactId?: string }) {
  const trpc = useTRPC();
  return useQuery(
    trpc.feedback.waiters.queryOptions(scope, {
      refetchInterval: WAITER_FALLBACK_POLL_MS,
      refetchIntervalInBackground: true,
    }),
  );
}

export function usePending(
  scope:
    | { type: "artifact"; artifactId: string }
    | { type: "board"; board: string },
) {
  const trpc = useTRPC();
  return useQuery(
    trpc.feedback.pending.queryOptions(
      { scope },
      {
        refetchInterval: WAITER_FALLBACK_POLL_MS,
        refetchIntervalInBackground: true,
      },
    ),
  );
}
