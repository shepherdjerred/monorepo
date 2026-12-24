/**
 * Pure filtering and selection helpers for the hero matchup picker.
 *
 * Opponents arrive in preferred display order (most played first); a query
 * narrows the list while keeping prefix matches ahead of substring matches so
 * typing "Sy" surfaces Syndra before Sylas-less substring hits.
 */

export type MatchupPickerOption = {
  id: number;
  name: string;
  href: string;
  /** Optional secondary line in the dropdown, e.g. "58.4% · 89 games". */
  detail?: string | undefined;
};

function normalized(text: string): string {
  return text.trim().toLocaleLowerCase("en-US");
}

/** Opponents matching `query`, prefix matches first, preserving source order within each tier. */
export function filterMatchupOptions(
  opponents: readonly MatchupPickerOption[],
  query: string,
): MatchupPickerOption[] {
  const needle = normalized(query);
  if (needle.length === 0) return [...opponents];
  const prefix: MatchupPickerOption[] = [];
  const contains: MatchupPickerOption[] = [];
  for (const option of opponents) {
    const name = normalized(option.name);
    if (name.startsWith(needle)) {
      prefix.push(option);
    } else if (name.includes(needle)) {
      contains.push(option);
    }
  }
  return [...prefix, ...contains];
}

/**
 * The opponent chosen when the user submits the form: an active/highlighted
 * option wins, otherwise an exact name match, otherwise the first filtered
 * match when the user has typed something.
 */
export function resolveMatchupSubmission(
  opponents: readonly MatchupPickerOption[],
  query: string,
  highlighted?: MatchupPickerOption,
): MatchupPickerOption | undefined {
  if (highlighted !== undefined) return highlighted;
  const needle = normalized(query);
  if (needle.length === 0) return undefined;
  const exact = opponents.find((option) => normalized(option.name) === needle);
  if (exact !== undefined) return exact;
  return filterMatchupOptions(opponents, query)[0];
}
