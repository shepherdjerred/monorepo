export type MultiSelectOption = {
  value: string;
  /** The words on the option and its chip; also what search matches. */
  label: string;
  /** A short fact on the right: "14 players". */
  meta?: string;
  /** Extra words search should match, such as a category. */
  keywords?: string;
  disabled?: boolean;
};

export type MultiSelectGroup = {
  /** Left out for a single unnamed group. */
  label?: string;
  options: readonly MultiSelectOption[];
};

/** Lower case with accents and punctuation removed, so "kaisa" finds "Kai'Sa". */
export function foldSearchText(text: string): string {
  return text
    .normalize("NFD")
    .replaceAll(/[^\p{L}\p{N}]/gu, "")
    .toLocaleLowerCase();
}

/** The groups with only the options a query matches; empty groups are dropped. */
export function filterGroups(
  groups: readonly MultiSelectGroup[],
  query: string,
): MultiSelectGroup[] {
  const needle = foldSearchText(query);
  return groups
    .map((group) => ({
      ...group,
      options:
        needle === ""
          ? group.options
          : group.options.filter((option) =>
              foldSearchText(
                `${option.label} ${option.keywords ?? ""}`,
              ).includes(needle),
            ),
    }))
    .filter((group) => group.options.length > 0);
}

/** Where the highlight goes for a key, clamped to the list. */
export function nextActiveIndex(
  key: "ArrowDown" | "ArrowUp" | "Home" | "End" | "PageDown" | "PageUp",
  current: number,
  count: number,
): number {
  const last = count - 1;
  const step = {
    ArrowDown: current + 1,
    ArrowUp: current - 1,
    PageDown: current + 10,
    PageUp: current - 10,
    Home: 0,
    End: last,
  }[key];
  return Math.max(0, Math.min(step, last));
}

export function toggleValue(
  selected: readonly string[],
  value: string,
): string[] {
  return selected.includes(value)
    ? selected.filter((entry) => entry !== value)
    : [...selected, value];
}
