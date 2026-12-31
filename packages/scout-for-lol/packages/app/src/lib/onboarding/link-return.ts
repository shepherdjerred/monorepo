/**
 * Riot's callback always lands on `/app/settings`. When linking starts in
 * setup, this remembers in the same tab that it did, so settings can send the
 * person back. Nothing here is a URL: the only destination is setup, and the
 * only thing carried is the server being set up.
 */
import { z } from "zod";
import { DiscordGuildIdSchema, type DiscordGuildId } from "@scout-for-lol/data";
import type { RiotLinkResult } from "#src/lib/riot-link.ts";

const RETURN_KEY = "scout_riot_link_return";
const SKIPPED_KEY = "scout_setup_link_skipped";

/** Riot sign-on takes minutes at most; anything older is a different visit. */
export const LINK_RETURN_TTL_MS = 15 * 60_000;

const ReturnSchema = z.strictObject({
  to: z.literal("setup"),
  guild: DiscordGuildIdSchema.nullable(),
  at: z.number(),
});

type TabStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function rememberSetupReturn(
  storage: TabStorage,
  guild: DiscordGuildId | null,
  now: number,
): void {
  storage.setItem(RETURN_KEY, JSON.stringify({ to: "setup", guild, at: now }));
}

export function forgetSetupReturn(storage: TabStorage): void {
  storage.removeItem(RETURN_KEY);
}

function parseJson(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    return null;
  }
}

/**
 * What was remembered, or null when setup did not start this. Reading it leaves
 * it there; `forgetSetupReturn` clears it once it has been used.
 */
export function peekSetupReturn(
  storage: TabStorage,
  now: number,
): { guild: DiscordGuildId | null } | null {
  const stored = storage.getItem(RETURN_KEY);
  if (stored === null) return null;
  const parsed = ReturnSchema.safeParse(parseJson(stored));
  if (!parsed.success) return null;
  const age = now - parsed.data.at;
  return age >= 0 && age <= LINK_RETURN_TTL_MS
    ? { guild: parsed.data.guild }
    : null;
}

export function setupReturnPath(
  guild: DiscordGuildId | null,
  result: RiotLinkResult,
): string {
  const query = new URLSearchParams(guild === null ? {} : { guild });
  query.set("riot", result);
  return `/welcome?${query.toString()}`;
}

/** "Later" holds for this tab, across the trip to Discord to add Scout. */
export function skipLinkStep(storage: TabStorage): void {
  storage.setItem(SKIPPED_KEY, "true");
}

export function isLinkStepSkipped(storage: TabStorage): boolean {
  return storage.getItem(SKIPPED_KEY) === "true";
}
