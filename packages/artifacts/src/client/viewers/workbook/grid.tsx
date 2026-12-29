import { useVirtualizer, type Virtualizer } from "@tanstack/react-virtual";
import type { SheetCellAnchor } from "@shepherdjerred/artifacts/contract";
import { spreadsheetColumnName } from "@shepherdjerred/artifacts/workbook-anchors";
import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type RefCallback,
  type RefObject,
} from "react";
import type { AnchorAdapter, ReviewState } from "#client/viewers/types.ts";
import {
  placeKeyboardComment,
  useSheetAnchors,
} from "#client/viewers/spreadsheet/anchors.ts";
import { WorkbookGridCell } from "./grid-cell.tsx";
import {
  cellKey,
  containsCell,
  pasteInto,
  type Bounds,
  type CellEdit,
  type Coordinate,
  type ShownCell,
} from "./grid-model.ts";

const HEADER_HEIGHT = 32;
const ROW_HEIGHT = 34;
const MAX_EMBED_HEIGHT = 306;
const SCROLLBAR_SPACE = 16;
const MOVE: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1],
  ArrowUp: [-1, 0],
  ArrowDown: [1, 0],
};

type GridProps = {
  readonly path: string;
  readonly sheet: string;
  readonly sheetId: string;
  readonly bounds: Bounds;
  readonly readCell: (cell: Coordinate) => ShownCell;
  readonly onChanges: (edits: readonly CellEdit[]) => void;
  readonly onSelection: (cell: Coordinate) => void;
  readonly showError: (error: string) => void;
  readonly adapterRef?: { current: AnchorAdapter | null } | undefined;
  readonly reveal?: SheetCellAnchor | null | undefined;
  readonly onReveal: (anchor: SheetCellAnchor) => void;
  readonly onViewChange: () => void;
  readonly review?: ReviewState | null | undefined;
  readonly fitRange?: boolean;
};

function Space({
  height,
  span,
}: {
  readonly height: number;
  readonly span: number;
}): React.JSX.Element | null {
  return height <= 0 ? null : (
    <tr aria-hidden="true" className="ar-sheet-space">
      <td colSpan={span} style={{ height }} />
    </tr>
  );
}

function gridBlockSize(fitRange: boolean, count: number): number | undefined {
  return fitRange
    ? Math.min(
        MAX_EMBED_HEIGHT,
        HEADER_HEIGHT + count * ROW_HEIGHT + SCROLLBAR_SPACE,
      )
    : undefined;
}

function GridHeader({
  columns,
}: {
  readonly columns: readonly number[];
}): React.JSX.Element {
  return (
    <thead>
      <tr style={{ height: HEADER_HEIGHT }}>
        <th scope="col" className="ar-sheet-row-number">
          <span className="ui-sr-only">Row</span>
        </th>
        {columns.map((column) => (
          <th key={column} scope="col" data-sheet-column={column}>
            {spreadsheetColumnName(column)}
          </th>
        ))}
      </tr>
    </thead>
  );
}

function useGridColumns({ startColumn, endColumn }: Bounds): number[] {
  return useMemo(
    () =>
      Array.from(
        { length: endColumn - startColumn + 1 },
        (_, index) => index + startColumn,
      ),
    [startColumn, endColumn],
  );
}

function useGridScrollRef(
  rootRef: RefObject<HTMLDivElement | null>,
  bounds: Bounds,
  reveal: SheetCellAnchor | null | undefined,
  virtualizer: Virtualizer<HTMLDivElement, Element>,
): RefCallback<HTMLDivElement> {
  return useCallback(
    (scroller) => {
      rootRef.current = scroller;
      if (scroller === null || !reveal || !containsCell(bounds, reveal)) return;

      // Let the virtualizer connect to the mounted scroll element first.
      const frame = globalThis.requestAnimationFrame(() => {
        virtualizer.scrollToIndex(reveal.row - bounds.startRow, {
          align: "center",
        });
        const cell = scroller.querySelector<HTMLElement>(
          `thead [data-sheet-column="${String(reveal.column)}"]`,
        );
        if (cell !== null) {
          scroller.scrollTo({
            left:
              cell.offsetLeft - (scroller.clientWidth - cell.offsetWidth) / 2,
          });
        }
      });
      return () => {
        globalThis.cancelAnimationFrame(frame);
        rootRef.current = null;
      };
    },
    [rootRef, bounds, reveal, virtualizer],
  );
}

export function WorkbookGrid({
  path,
  sheet,
  sheetId,
  bounds,
  readCell,
  onChanges,
  onSelection,
  showError,
  adapterRef,
  reveal,
  onReveal,
  onViewChange,
  review = null,
  fitRange = false,
}: GridProps): React.JSX.Element {
  const root = useRef<HTMLDivElement>(null);
  const ownAdapter = useRef<AnchorAdapter | null>(null);
  const [selected, setSelected] = useState<Coordinate>({
    row: bounds.startRow,
    column: bounds.startColumn,
  });
  const [editing, setEditing] = useState<Coordinate | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const focusControl = useCallback((control: HTMLButtonElement | null) => {
    if (control === null) return;
    control.focus({ preventScroll: true });
    control.scrollIntoView({ block: "nearest", inline: "nearest" });
    setFocus(null);
  }, []);
  const count = bounds.endRow - bounds.startRow + 1;
  const blockSize = gridBlockSize(fitRange, count);
  const columns = useGridColumns(bounds);
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => root.current,
    estimateSize: () => ROW_HEIGHT,
    paddingStart: HEADER_HEIGHT,
    scrollPaddingStart: HEADER_HEIGHT,
    overscan: 5,
  });
  const scrollRef = useGridScrollRef(root, bounds, reveal, virtualizer);
  const items = virtualizer.getVirtualItems();
  const before = (items[0]?.start ?? HEADER_HEIGHT) - HEADER_HEIGHT;
  const after =
    virtualizer.getTotalSize() - (items.at(-1)?.end ?? HEADER_HEIGHT);

  useSheetAnchors({
    ref: root,
    path,
    sheet,
    sheetId,
    adapterRef: adapterRef ?? ownAdapter,
    onReveal,
    onViewChange,
  });

  function select(cell: Coordinate): void {
    setSelected(cell);
    onSelection(cell);
  }

  function move(cell: Coordinate): void {
    select(cell);
    virtualizer.scrollToIndex(cell.row - bounds.startRow, { align: "auto" });
    setFocus(cellKey(cell));
  }

  function endEdit(edit: CellEdit | null, restore: boolean): void {
    setEditing(null);
    if (edit !== null) onChanges([edit]);
    if (restore) setFocus(cellKey(selected));
  }

  function comment(
    cell: Coordinate,
    event: React.MouseEvent<HTMLButtonElement>,
  ): void {
    placeKeyboardComment(review, event, {
      type: "cell",
      path,
      sheet,
      sheetId,
      ...cell,
    });
  }

  function keyboard(event: React.KeyboardEvent<HTMLTableElement>): void {
    if (
      !(event.target instanceof HTMLButtonElement) ||
      event.defaultPrevented ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.nativeEvent.isComposing
    )
      return;
    const step = MOVE[event.key];
    if (step !== undefined) {
      const next = {
        row: selected.row + step[0],
        column: selected.column + step[1],
      };
      if (!containsCell(bounds, next)) return;
      event.preventDefault();
      event.stopPropagation();
      move(next);
    } else if (
      readCell(selected).editable &&
      (event.key === "Enter" || event.key === "F2")
    ) {
      event.preventDefault();
      setEditing(selected);
    } else if (readCell(selected).editable && event.key === "Delete") {
      event.preventDefault();
      onChanges([{ ...selected, text: "" }]);
    }
  }

  function paste(event: React.ClipboardEvent<HTMLTableElement>): void {
    const text = event.clipboardData.getData("text/plain");
    if (editing !== null && !text.includes("\t") && !text.includes("\n"))
      return;
    event.preventDefault();
    try {
      onChanges(
        pasteInto(
          selected,
          text,
          (cell) => containsCell(bounds, cell) && readCell(cell).editable,
        ),
      );
      setEditing(null);
      setFocus(cellKey(selected));
    } catch (error) {
      showError(
        error instanceof Error ? error.message : "Paste could not be read.",
      );
    }
  }

  return (
    <div
      className="ar-sheet-scroll ar-workbook-grid"
      ref={scrollRef}
      onScroll={onViewChange}
      style={{ blockSize }}
    >
      <table
        role="grid"
        aria-label={sheet}
        aria-rowcount={count + 1}
        aria-colcount={columns.length + 1}
        onKeyDown={keyboard}
        onPaste={paste}
      >
        <GridHeader columns={columns} />
        <tbody>
          <Space height={before} span={columns.length + 1} />
          {items.map((item) => {
            const row = bounds.startRow + item.index;
            return (
              <tr
                key={row}
                aria-rowindex={item.index + 2}
                data-sheet-row={row}
                style={{ height: ROW_HEIGHT }}
              >
                <th scope="row" className="ar-sheet-row-number">
                  {row}
                </th>
                {columns.map((column) => {
                  const cell = { row, column };
                  return (
                    <WorkbookGridCell
                      key={column}
                      cell={cell}
                      value={readCell(cell)}
                      selected={
                        selected.row === row && selected.column === column
                      }
                      editing={
                        editing?.row === row && editing.column === column
                      }
                      buttonRef={
                        focus === cellKey(cell) ? focusControl : undefined
                      }
                      onSelect={select}
                      onStart={setEditing}
                      onFinish={endEdit}
                      onComment={comment}
                    />
                  );
                })}
              </tr>
            );
          })}
          <Space height={after} span={columns.length + 1} />
        </tbody>
      </table>
    </div>
  );
}
