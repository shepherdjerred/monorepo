/** The part of a Riot ID people are called by: everything before the "#". */
function gameNameOf(riotId: string): string {
  return (riotId.split("#")[0] ?? "").trim().slice(0, 100);
}

/**
 * "Name in Scout" fills itself from the Riot ID until the person types their
 * own. Returns the name the field should now hold.
 */
export function nameFollowingRiotId(
  name: string,
  previousRiotId: string,
  riotId: string,
): string {
  return name === "" || name === gameNameOf(previousRiotId)
    ? gameNameOf(riotId)
    : name;
}
