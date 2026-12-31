type Counted = { readonly value: number; readonly you?: boolean };

/**
 * The highest values first, at most `limit` of them. If you would be cut, you
 * take the last place. Equal values keep the order they came in.
 */
export function keepWithYou<T extends Counted>(
  people: readonly T[],
  limit: number,
): readonly T[] {
  const ranked = people.toSorted((a, b) => b.value - a.value);
  const kept = ranked.slice(0, limit);
  const you = ranked.find((person) => person.you === true);
  if (you === undefined || kept.includes(you)) return kept;
  return [...kept.slice(0, limit - 1), you];
}
