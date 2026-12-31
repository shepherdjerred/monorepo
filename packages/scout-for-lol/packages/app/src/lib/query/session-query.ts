import { Loaded } from "@shepherdjerred/loaded";

/**
 * Session reads sit on the boundary between authentication and availability.
 * A successful `{ user: null }` response means signed out; a rejected request
 * only means the backend could not answer. In development the Bun watcher
 * briefly creates the latter state whenever it restarts the backend.
 */
export const SESSION_QUERY_OPTIONS = {
  retry: 10,
  retryDelay: 500,
  // Another tab may have signed someone else in since the last answer.
  refetchOnWindowFocus: "always" as const,
  refetchInterval: (query: { state: { status: string } }) =>
    query.state.status === "error" && 2000,
};

export type SessionGuardState =
  | "loading"
  | "authenticated"
  | "anonymous"
  | "unavailable";

/**
 * Classify a session query without turning transport errors into sign-outs.
 * Cached successful data remains authoritative during a failed background
 * refresh, so an already-rendered authenticated route stays mounted.
 */
export function resolveSessionGuardState(
  session: Loaded<{ user: object | null }>,
): SessionGuardState {
  return Loaded.match(session, {
    loading: () => "loading",
    error: () => "unavailable",
    // `degraded` lands here too, which is the whole point: a failed background
    // refresh over a cached session must not read as a sign-out.
    available: (data) => (data.user === null ? "anonymous" : "authenticated"),
  });
}
