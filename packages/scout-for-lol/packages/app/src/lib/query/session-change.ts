import * as Sentry from "@sentry/react";
import {
  hashKey,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { z } from "zod";

const SessionSchema = z.object({
  user: z.object({ id: z.string() }).nullable(),
});

/**
 * Drop everything read for one person once the session is somebody else's,
 * signed out included. Another tab can change who is signed in, and most keys
 * do not name the person, `/players/me` among them. Queries on screen are read
 * again; the session itself is kept, being the answer that was just given.
 */
export function forgetOnSessionChange(
  queryClient: QueryClient,
  sessionKey: QueryKey,
): () => void {
  const sessionHash = hashKey(sessionKey);
  let known: string | null | undefined;
  return queryClient.getQueryCache().subscribe((event) => {
    if (
      event.type !== "updated" ||
      event.action.type !== "success" ||
      event.query.queryHash !== sessionHash
    ) {
      return;
    }
    const current =
      SessionSchema.parse(event.query.state.data).user?.id ?? null;
    const previous = known;
    known = current;
    if (previous === undefined || previous === current) return;
    Promise.resolve(
      queryClient.resetQueries({
        predicate: (query) => query.queryHash !== sessionHash,
      }),
    ).catch((error: unknown) => {
      Sentry.captureException(error);
    });
  });
}
