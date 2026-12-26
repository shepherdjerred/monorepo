export type SortDirection = "ascending" | "descending";

export type ClientSortState<K extends string> = {
  readonly column: K;
  readonly direction: SortDirection;
};

export type ColumnAccessor<T> =
  | { readonly kind: "number"; readonly getValue: (row: T) => number }
  | { readonly kind: "text"; readonly getValue: (row: T) => string };

const TEXT_COLLATOR = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

export function nextSortState<K extends string>(
  current: ClientSortState<K> | null,
  clickedColumn: K,
): ClientSortState<K> {
  if (current?.column === clickedColumn) {
    return {
      column: clickedColumn,
      direction: current.direction === "ascending" ? "descending" : "ascending",
    };
  }
  return {
    column: clickedColumn,
    direction: "ascending",
  };
}

export function sortItems<T, K extends string>(
  items: readonly T[],
  state: ClientSortState<K> | null,
  accessors: Readonly<Record<K, ColumnAccessor<T>>>,
): T[] {
  const copy = [...items];
  if (state === null) {
    return copy;
  }
  const accessor = accessors[state.column];
  const factor = state.direction === "ascending" ? 1 : -1;

  if (accessor.kind === "number") {
    const decorated = copy.map((item) => ({
      item,
      value: accessor.getValue(item),
    }));
    decorated.sort((left, right) => factor * (left.value - right.value));
    return decorated.map((entry) => entry.item);
  }

  const decorated = copy.map((item) => ({
    item,
    value: accessor.getValue(item),
  }));
  decorated.sort(
    (left, right) => factor * TEXT_COLLATOR.compare(left.value, right.value),
  );
  return decorated.map((entry) => entry.item);
}

export function formatSortAnnouncement(
  columnLabel: string,
  direction: SortDirection,
  rowCount: number,
): string {
  const noun = rowCount === 1 ? "row" : "rows";
  return `Sorted by ${columnLabel}, ${direction}, ${String(rowCount)} ${noun}`;
}

/**
 * Each row's place, highest value first. Equal values share a place and the
 * next one skips ahead (1, 2, 2, 4), whichever way the table is sorted. The
 * value is the sorted column's, or `measure` while the table is sorted by text.
 */
export function rankRows<Row, K extends string>(
  rows: readonly Row[],
  sorted: ClientSortState<K> | null,
  accessors: Readonly<Record<K, ColumnAccessor<Row>>>,
  measure: (row: Row) => number,
): ReadonlyMap<Row, number> {
  const accessor = sorted === null ? undefined : accessors[sorted.column];
  const valueOf = accessor?.kind === "number" ? accessor.getValue : measure;
  const ordered = rows
    .map((row) => ({ row, value: valueOf(row) }))
    .toSorted((left, right) => right.value - left.value);
  const ranks = new Map<Row, number>();
  let place = 0;
  let previous: number | undefined;
  for (const [index, { row, value }] of ordered.entries()) {
    if (value !== previous) {
      place = index + 1;
      previous = value;
    }
    ranks.set(row, place);
  }
  return ranks;
}

/** Rows split by group, in label order, keeping each group's row order. */
export function groupRows<Row>(
  rows: readonly Row[],
  labelOf: (row: Row) => string,
): readonly { readonly label: string; readonly rows: readonly Row[] }[] {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const label = labelOf(row);
    const group = groups.get(label);
    if (group === undefined) {
      groups.set(label, [row]);
    } else {
      group.push(row);
    }
  }
  return [...groups]
    .map(([label, grouped]) => ({ label, rows: grouped }))
    .toSorted((left, right) => left.label.localeCompare(right.label));
}
