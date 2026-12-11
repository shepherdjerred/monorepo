/** Shown wherever a player's name is unavailable; a raw UUID is never shown. */
export const UNKNOWN_PLAYER_NAME = "Unknown player";

const UUID_PATTERN =
  /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/iu;

/**
 * The first real name among BlueMap's name candidates, or "Unknown player".
 * BlueMap's PlayerMarker defaults its name to the player's UUID until the
 * server sends one, so a UUID-shaped name, or one equal to the marker's UUID,
 * is skipped.
 */
export function resolvePlayerName(
  candidates: readonly (string | null | undefined)[],
  uuid?: string | null,
): string {
  const named = candidates
    .map((candidate) => candidate?.trim() ?? "")
    .find(
      (candidate) =>
        candidate !== "" &&
        candidate !== uuid &&
        candidate !== UNKNOWN_PLAYER_NAME &&
        !UUID_PATTERN.test(candidate),
    );
  return named ?? UNKNOWN_PLAYER_NAME;
}
