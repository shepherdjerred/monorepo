import { type RefObject, useMemo } from "react";
import type { SheetCellAnchor } from "@shepherdjerred/artifacts/contract";
import type { Point } from "#client/lib/geometry.ts";
import type {
  AnchorAdapter,
  ReviewState,
  ViewerProps,
} from "#client/viewers/types.ts";
import { useAdapterRegistration } from "#client/viewers/use-adapter-registration.ts";

function visiblePoint(root: HTMLElement, cell: HTMLElement): Point | null {
  const cellRect = cell.getBoundingClientRect();
  const view = root.getBoundingClientRect();
  const headBottom =
    root.querySelector("thead")?.getBoundingClientRect().bottom ?? view.top;
  const gutterRight =
    root.querySelector("thead th")?.getBoundingClientRect().right ?? view.left;
  const top = Math.max(
    cellRect.top,
    cell.closest("thead") === null ? headBottom : view.top,
  );
  const left = Math.max(cellRect.left, gutterRight);
  const right = Math.min(cellRect.right, view.left + root.clientWidth);
  const bottom = Math.min(cellRect.bottom, view.top + root.clientHeight);
  if (top >= bottom || left >= right) return null;
  return { x: right - Math.min(9, (right - left) / 2), y: (top + bottom) / 2 };
}

function addressedCell(
  root: HTMLElement,
  row: number,
  column: number,
): HTMLElement | null {
  return root.querySelector<HTMLElement>(
    `[data-sheet-row="${String(row)}"] > [data-sheet-column="${String(column)}"]`,
  );
}

export function useSheetAnchors({
  ref,
  path,
  sheet,
  sheetId,
  adapterRef,
  onReveal,
  onViewChange,
}: {
  readonly ref: RefObject<HTMLDivElement | null>;
  readonly path: string;
  readonly sheet: string;
  readonly sheetId?: string | undefined;
  readonly adapterRef: ViewerProps["adapterRef"];
  readonly onReveal: (target: SheetCellAnchor) => void;
  readonly onViewChange: () => void;
}): void {
  const adapter = useMemo<AnchorAdapter>(
    () => ({
      toAnchor(point) {
        const root = ref.current;
        const cell = root?.ownerDocument
          .elementFromPoint(point.x, point.y)
          ?.closest<HTMLElement>("[data-sheet-column]");
        if (
          root === null ||
          cell === null ||
          cell === undefined ||
          !root.contains(cell)
        )
          return null;
        const row = Number(cell.parentElement?.dataset["sheetRow"]);
        const column = Number(cell.dataset["sheetColumn"]);
        return Number.isInteger(row) && Number.isInteger(column)
          ? {
              type: "cell",
              path,
              sheet,
              row,
              column,
              ...(sheetId === undefined ? {} : { sheetId }),
            }
          : null;
      },
      toClient(anchor) {
        if (
          anchor.type !== "cell" ||
          anchor.path !== path ||
          (anchor.sheetId === undefined
            ? anchor.sheet !== sheet
            : anchor.sheetId !== sheetId)
        )
          return null;
        const root = ref.current;
        if (root === null) return null;
        const cell = addressedCell(root, anchor.row, anchor.column);
        return cell === null ? null : visiblePoint(root, cell);
      },
      reveal(anchor) {
        if (anchor.type === "cell" && anchor.path === path)
          onReveal({ ...anchor });
      },
    }),
    [ref, path, sheet, sheetId, onReveal],
  );
  useAdapterRegistration(adapterRef, adapter, onViewChange);
}

export function placeKeyboardComment(
  review: ReviewState | null,
  event: React.MouseEvent<HTMLButtonElement>,
  anchor: SheetCellAnchor,
): void {
  if (event.detail !== 0 || review?.commentMode !== true) return;
  const rect = event.currentTarget.getBoundingClientRect();
  review.onPlace(anchor, {
    x: (rect.left + rect.right) / 2,
    y: (rect.top + rect.bottom) / 2,
  });
}
