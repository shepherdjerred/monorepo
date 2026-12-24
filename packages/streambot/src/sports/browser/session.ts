import { z } from "zod";

/** The browser service's typed REST routes for one tab (`packages/browser`). */
export const SPORTS_TAB_PREFIX = "/v1/tabs";

const SessionSchema = z.looseObject({
  id: z.string().min(1),
});
const TabSchema = z.looseObject({
  id: z.string().optional(),
  tabId: z.string().optional(),
});

export type SportsBrowserJsonFn = (
  path: string,
  signal: AbortSignal,
  options?: RequestInit,
) => Promise<unknown>;

/** Start the persistent profile, or return the session it already runs in. */
export async function startSportsProfile(
  profileName: string,
  json: SportsBrowserJsonFn,
  signal: AbortSignal,
): Promise<string> {
  const started = SessionSchema.parse(
    await json(
      `/v1/profiles/${encodeURIComponent(profileName)}/start`,
      signal,
      {
        method: "POST",
        body: JSON.stringify({
          headed: false,
          extensions: true,
          viewport: { width: 1280, height: 720 },
        }),
      },
    ),
  );
  return started.id;
}

export async function openSportsBrowserTab(options: {
  readonly sessionId: string;
  readonly url: string;
  readonly json: SportsBrowserJsonFn;
  readonly signal: AbortSignal;
}): Promise<{ tabId: string }> {
  const { sessionId, url, json, signal } = options;
  const parsedTab = TabSchema.parse(
    await json(`${SPORTS_TAB_PREFIX}/open`, signal, {
      method: "POST",
      body: JSON.stringify({ sessionId, url }),
    }),
  );
  const tabId = parsedTab.tabId ?? parsedTab.id;
  if (tabId === undefined || tabId.length === 0) {
    throw new Error("Sports browser did not return a browser tab id");
  }
  return { tabId };
}
