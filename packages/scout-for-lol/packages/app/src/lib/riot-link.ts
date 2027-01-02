/**
 * Linking a Riot account: starting Riot's sign-on, and what to say about how it
 * ended. Riot's callback always lands on `/app/settings`.
 */
import { z } from "zod";
import { readCsrfCookie } from "#src/lib/query/trpc.ts";

const StartSchema = z.object({ authorizeUrl: z.url() });
const ErrorSchema = z.object({ message: z.string() });

const START_FAILED = "Couldn’t start Riot sign-in. Try again.";

/** Every way a link can end other than linked. */
export const RIOT_LINK_MESSAGES = {
  cancelled: "Riot sign-in was cancelled.",
  expired: "Sign-in expired. Try linking your account again.",
  failed: "Couldn’t link your Riot account. Try again.",
  "project-mismatch": "We couldn’t link this account.",
  "account-conflict": "This Riot account is linked to another Discord account.",
} as const;

export const RiotLinkResultSchema = z.enum([
  "linked",
  "cancelled",
  "expired",
  "failed",
  "project-mismatch",
  "account-conflict",
]);

export type RiotLinkResult = z.infer<typeof RiotLinkResultSchema>;

export function riotLinkMessage(result: string | null): string | null {
  const parsed = RiotLinkResultSchema.safeParse(result);
  return parsed.success && parsed.data !== "linked"
    ? RIOT_LINK_MESSAGES[parsed.data]
    : null;
}

/**
 * What finishing a link came to. The server may be newer than this page, so a
 * kind it doesn't know counts as a failure and still says something.
 */
export function linkCompletion(kind: string): {
  result: RiotLinkResult;
  error: string | null;
} {
  const parsed = RiotLinkResultSchema.safeParse(kind);
  if (!parsed.success) {
    return { result: "failed", error: RIOT_LINK_MESSAGES.expired };
  }
  return { result: parsed.data, error: riotLinkMessage(parsed.data) };
}

export class RiotLinkRejection extends Error {}

export async function startRiotLink(): Promise<void> {
  const response = await fetch("/api/auth/riot/start", {
    method: "POST",
    credentials: "include",
    headers: { "X-CSRF-Token": readCsrfCookie() ?? "" },
    signal: AbortSignal.timeout(30_000),
  });
  const body: unknown = await response.json();
  if (!response.ok) {
    const parsed = ErrorSchema.safeParse(body);
    throw new RiotLinkRejection(
      parsed.success ? parsed.data.message : START_FAILED,
    );
  }
  const { authorizeUrl } = StartSchema.parse(body);
  if (new URL(authorizeUrl).origin !== "https://auth.riotgames.com") {
    throw new Error(START_FAILED);
  }
  globalThis.location.assign(authorizeUrl);
}

export function riotLinkStartMessage(error: Error): string {
  return error instanceof RiotLinkRejection ? error.message : START_FAILED;
}
