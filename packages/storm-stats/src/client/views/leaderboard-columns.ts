import type { ReactNode } from "react";
import { formatInt } from "@shepherdjerred/storm-stats/shared/format/format.ts";

/** One column of a player leaderboard on the combat page. */
export type LeaderboardColumn<Row> = {
  readonly key: string;
  readonly label: string;
  readonly numeric?: boolean;
  readonly cellClassName?: string;
  readonly getValue?: (row: Row) => number;
  readonly render: (row: Row) => ReactNode;
};

/** A numeric, sortable column shown as a whole number unless rendered otherwise. */
export function numCol<Row>(
  key: string,
  label: string,
  getValue: (row: Row) => number,
  render?: (row: Row) => ReactNode,
): LeaderboardColumn<Row> {
  return {
    key,
    label,
    numeric: true,
    getValue,
    render: render ?? ((row) => formatInt(getValue(row))),
  };
}
