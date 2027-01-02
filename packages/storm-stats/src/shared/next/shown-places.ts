/**
 * Which worlds, or game modes, have their hours shown. Server and Worlds both
 * use this, so for the same dates they leave the same worlds out. Otherwise
 * one page could give away what the other leaves out.
 */

/**
 * The fewest people a figure saying where players went may cover. For fewer it
 * says where each of them went.
 */
export const MIN_PEOPLE_FOR_PLACES = 5;

/** One person's active time in one place. */
export type PlaceTime = { readonly uuid: string; readonly active: number };

export type ShownPlace<Key> = {
  readonly key: Key;
  readonly active: number;
  readonly players: number;
};

/**
 * The places that enough people were in to show, most time first. Server also
 * shows all hours played, so what is left out is at least two places with
 * enough people between them: one place's figure can't be had by subtracting.
 * The total itself stays even if it is all one place's: it isn't tied to a
 * place, and no public filter picks one.
 *
 * Pass every place's rows, for counted players only, even a place the caller
 * doesn't list: leaving rows out changes what is hidden.
 */
export function shownPlaces<Row extends PlaceTime, Key extends string>(
  rows: readonly Row[],
  key: (row: Row) => Key,
): ShownPlace<Key>[] {
  const places = new Map<Key, { active: number; players: Set<string> }>();
  for (const row of rows) {
    if (row.active <= 0) continue;
    const place = places.get(key(row)) ?? { active: 0, players: new Set() };
    place.active += row.active;
    place.players.add(row.uuid);
    places.set(key(row), place);
  }
  const ordered = [...places].toSorted(
    ([a, first], [b, second]) =>
      second.active - first.active || a.localeCompare(b),
  );
  const hidden = ordered.filter(
    ([, place]) => place.players.size < MIN_PEOPLE_FOR_PLACES,
  );
  const kept = ordered.filter((entry) => !hidden.includes(entry));
  const tooFew = () =>
    hidden.length < 2 ||
    new Set(hidden.flatMap(([, place]) => [...place.players])).size <
      MIN_PEOPLE_FOR_PLACES;
  while (hidden.length > 0 && kept.length > 0 && tooFew()) {
    const next = kept.pop();
    if (next !== undefined) hidden.push(next);
  }
  return kept.map(([name, { active, players }]) => ({
    key: name,
    active,
    players: players.size,
  }));
}
