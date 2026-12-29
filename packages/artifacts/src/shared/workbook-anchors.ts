import type { Anchor, SheetCellAnchor } from "./contract.ts";

export function spreadsheetColumnName(column: number): string {
  let name = "";
  for (
    let current = column;
    current > 0;
    current = Math.floor((current - 1) / 26)
  ) {
    name = String.fromCodePoint(65 + ((current - 1) % 26)) + name;
  }
  return name;
}

export function spreadsheetAnchorLabel(anchor: SheetCellAnchor): string {
  return `${anchor.sheet}!${spreadsheetColumnName(anchor.column)}${String(anchor.row)}`;
}

/** Older wait clients validate the full claimed batch against the original
 * anchor union. A text location preserves the cell's address on that wire. */
export function feedbackAnchor(anchor: Anchor): Anchor {
  return anchor.type === "cell"
    ? { type: "text", path: anchor.path, quote: spreadsheetAnchorLabel(anchor) }
    : anchor;
}
