/** Sorting for the staff tables, whose rows all arrive at once. */
import { useState } from "react";
import type {
  DataSort,
  SortDirection,
} from "@shepherdjerred/storm-theme/react";

export type SortValue<Row> = (row: Row) => string | number | null;

const text = new Intl.Collator("en-US", { numeric: true, sensitivity: "base" });

/** Rows without a value stay last in both directions. */
export function useSorted<Row>(
  rows: readonly Row[],
  values: Readonly<Record<string, SortValue<Row>>>,
  column: string,
  direction: SortDirection = "descending",
) {
  const [sort, setSort] = useState<DataSort>({ column, direction });
  const value = values[sort.column];
  const flip = sort.direction === "ascending" ? 1 : -1;
  const sorted =
    value === undefined
      ? rows
      : rows.toSorted((a, b) => {
          const left = value(a);
          const right = value(b);
          if (left === null || right === null)
            return (left === null ? 1 : 0) - (right === null ? 1 : 0);
          return (
            flip *
            (typeof left === "number" && typeof right === "number"
              ? left - right
              : text.compare(String(left), String(right)))
          );
        });
  return { rows: sorted, sort, onSort: setSort };
}
