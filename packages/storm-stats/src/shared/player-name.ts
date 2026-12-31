/** Shown wherever a player's name is unavailable; a raw UUID is never shown. */
export const UNKNOWN_PLAYER_NAME = "Unknown player";

const UUID_PATTERN =
  /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/iu;

/**
 * The plugin's backfill once synthesized `Player-<first 8 UUID hex digits>`
 * for offline players it could not name. Minecraft names cannot contain `-`,
 * so this shape is never a real player name.
 */
const UUID_PREFIX_NAME_PATTERN = /^Player-[0-9a-f]{8}$/iu;

/** `name` trimmed when it is a real player name, or `null` for a missing value or a UUID stand-in. */
export function knownPlayerName(
  name: string | null | undefined,
  uuid?: string | null,
): string | null {
  if (name === null || name === undefined) return null;
  const trimmed = name.trim();
  if (trimmed === UNKNOWN_PLAYER_NAME || trimmed.length === 0) return null;
  if (uuid !== null && uuid !== undefined && trimmed === uuid) return null;
  return UUID_PATTERN.test(trimmed) || UUID_PREFIX_NAME_PATTERN.test(trimmed)
    ? null
    : trimmed;
}

/** The name to display for a player: their name, or "Unknown player". */
export function displayPlayerName(
  name: string | null | undefined,
  uuid?: string | null,
): string {
  return knownPlayerName(name, uuid) ?? UNKNOWN_PLAYER_NAME;
}

/**
 * Whether a player can appear on a public leaderboard. Unnamed players are left
 * out before ranking and limiting, so positions have no gaps; server totals
 * still count them.
 */
export function hasPlayerName(name: string): boolean {
  return knownPlayerName(name) !== null;
}
