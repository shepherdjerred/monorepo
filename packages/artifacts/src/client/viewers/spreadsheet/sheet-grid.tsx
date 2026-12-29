import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDownIcon, ArrowUpDownIcon, ArrowUpIcon } from "lucide-react";
import { useCallback, useId, useMemo, useRef, useState } from "react";
import type { SheetCellAnchor } from "@shepherdjerred/artifacts/contract";
import { spreadsheetColumnName } from "@shepherdjerred/artifacts/workbook-anchors";
import type { ViewerProps } from "#client/viewers/types.ts";
import {
  dataRows,
  type Cell,
  type Sheet,
  type SheetSort,
} from "#shared/spreadsheet-data.ts";
import { placeKeyboardComment, useSheetAnchors } from "./anchors.ts";

const HEADER_HEIGHT = 40;
const ROW_HEIGHT = 34;

type HeaderProps = {
  readonly label: Cell;
  readonly anchor: SheetCellAnchor;
  readonly hasSourceHeader: boolean;
  readonly sort: SheetSort | null;
  readonly onSort: (column: number) => void;
  readonly review: ViewerProps["review"];
};

function SheetHeader({
  label,
  anchor,
  hasSourceHeader,
  sort,
  onSort,
  review,
}: HeaderProps): React.JSX.Element {
  const selected = sort?.column === anchor.column - 1 ? sort : null;
  const icon =
    selected === null ? (
      <ArrowUpDownIcon />
    ) : selected.descending ? (
      <ArrowDownIcon />
    ) : (
      <ArrowUpIcon />
    );
  const ariaSort =
    selected === null
      ? undefined
      : selected.descending
        ? "descending"
        : "ascending";
  return (
    <th scope="col" aria-sort={ariaSort} data-sheet-column={anchor.column}>
      <button
        type="button"
        onClick={(event) => {
          if (hasSourceHeader && review?.commentMode === true)
            placeKeyboardComment(review, event, anchor);
          else onSort(anchor.column - 1);
        }}
      >
        <span className="ar-sheet-letter">
          {spreadsheetColumnName(anchor.column)}
        </span>
        <span className="ar-sheet-heading" title={String(label ?? "")}>
          {label}
        </span>
        <span aria-hidden="true">{icon}</span>
      </button>
    </th>
  );
}

function GridCell({
  value,
  anchor,
  review,
}: {
  readonly value: Cell;
  readonly anchor: SheetCellAnchor;
  readonly review: ViewerProps["review"];
}): React.JSX.Element {
  const text = String(value ?? "");
  return (
    <td data-sheet-column={anchor.column} title={text}>
      {review?.commentMode === true ? (
        <button
          type="button"
          aria-label={`${spreadsheetColumnName(anchor.column)}${String(anchor.row)} ${text}`.trimEnd()}
          onClick={(event) => {
            placeKeyboardComment(review, event, anchor);
          }}
        >
          {text}
        </button>
      ) : (
        text
      )}
    </td>
  );
}

function Space({
  height,
  columns,
}: {
  readonly height: number;
  readonly columns: number;
}): React.JSX.Element | null {
  if (height <= 0) return null;
  return (
    <tr aria-hidden="true" className="ar-sheet-space">
      <td colSpan={columns + 1} style={{ height }} />
    </tr>
  );
}

type GridProps = Pick<ViewerProps, "review" | "adapterRef" | "onViewChange"> & {
  readonly sheet: Sheet;
  readonly path: string;
  readonly target: SheetCellAnchor | null;
  readonly onReveal: (target: SheetCellAnchor) => void;
};

export function SheetGrid({
  sheet,
  path,
  target,
  onReveal,
  review,
  adapterRef,
  onViewChange,
}: GridProps): React.JSX.Element {
  const root = useRef<HTMLDivElement>(null);
  const id = useId();
  const [sort, setSort] = useState<SheetSort | null>(null);
  const rows = useMemo(() => dataRows(sheet, sort), [sheet, sort]);
  const header = sheet.rows[0]?.number === 1 ? sheet.rows[0] : null;
  const columns = useMemo(
    () => Array.from({ length: sheet.columns }, (_, index) => index + 1),
    [sheet.columns],
  );
  const virtualizer = useVirtualizer({
    count: rows.length,
    estimateSize: () => ROW_HEIGHT,
    paddingStart: HEADER_HEIGHT,
    scrollPaddingStart: HEADER_HEIGHT,
    getScrollElement: () => root.current,
    overscan: 5,
  });

  useSheetAnchors({
    ref: root,
    path,
    sheet: sheet.name,
    adapterRef,
    onReveal,
    onViewChange,
  });
  const attachScroller = useCallback(
    (scroller: HTMLDivElement | null) => {
      if (scroller === null) return;
      root.current = scroller;
      // The virtualizer connects to the scroller during the layout phase.
      const frame = requestAnimationFrame(() => {
        onViewChange();
        if (target?.sheet !== sheet.name) return;
        const itemIndex = rows.findIndex((row) => row.number === target.row);
        if (itemIndex !== -1)
          virtualizer.scrollToIndex(itemIndex, { align: "center" });
        const headerCell = scroller.querySelector<HTMLElement>(
          `thead [data-sheet-column="${String(target.column)}"]`,
        );
        if (headerCell !== null)
          scroller.scrollTo({
            left: Math.max(
              0,
              headerCell.offsetLeft -
                (scroller.clientWidth - headerCell.offsetWidth) / 2,
            ),
          });
      });
      return () => {
        cancelAnimationFrame(frame);
        root.current = null;
      };
    },
    [onViewChange, rows, sheet.name, target, virtualizer],
  );

  function sortColumn(column: number): void {
    setSort((previous) => ({
      column,
      descending: previous?.column === column && !previous.descending,
    }));
    root.current?.scrollTo({ top: 0 });
  }

  const items = virtualizer.getVirtualItems();
  const before = (items[0]?.start ?? HEADER_HEIGHT) - HEADER_HEIGHT;
  const after =
    virtualizer.getTotalSize() - (items.at(-1)?.end ?? HEADER_HEIGHT);
  const anchor = (row: number, column: number): SheetCellAnchor => ({
    type: "cell",
    path,
    sheet: sheet.name,
    row,
    column,
  });
  const sortStatus =
    sort === null
      ? ""
      : `Sorted by ${String(header?.cells[sort.column] ?? spreadsheetColumnName(sort.column + 1))}, ${sort.descending ? "descending" : "ascending"}.`;
  return (
    <div
      className="ar-sheet-scroll"
      ref={attachScroller}
      onScroll={onViewChange}
      tabIndex={0}
      role="region"
      aria-labelledby={id}
    >
      <span className="ui-sr-only" role="status">
        {sortStatus}
      </span>
      <table aria-rowcount={rows.length + 1}>
        <caption id={id} className="ui-sr-only">
          {sheet.name}
        </caption>
        <thead>
          <tr style={{ height: HEADER_HEIGHT }} data-sheet-row={header?.number}>
            <th scope="col" className="ar-sheet-row-number">
              <span className="ui-sr-only">Row</span>
              {header?.number}
            </th>
            {columns.map((column) => (
              <SheetHeader
                key={column}
                label={header?.cells[column - 1] ?? null}
                anchor={anchor(1, column)}
                hasSourceHeader={header !== null}
                sort={sort}
                onSort={sortColumn}
                review={review}
              />
            ))}
          </tr>
        </thead>
        <tbody>
          <Space height={before} columns={sheet.columns} />
          {items.map((item) => {
            const row = rows[item.index];
            if (row === undefined) return null;
            return (
              <tr
                key={row.number}
                aria-rowindex={item.index + 2}
                style={{ height: ROW_HEIGHT }}
                data-sheet-row={row.number}
              >
                <th scope="row" className="ar-sheet-row-number">
                  {row.number}
                </th>
                {columns.map((column) => (
                  <GridCell
                    key={column}
                    value={row.cells[column - 1] ?? null}
                    anchor={anchor(row.number, column)}
                    review={review}
                  />
                ))}
              </tr>
            );
          })}
          <Space height={after} columns={sheet.columns} />
        </tbody>
      </table>
    </div>
  );
}
