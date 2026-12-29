import { useRef, useState, type RefCallback } from "react";
import {
  cellKey,
  cellName,
  type CellEdit,
  type Coordinate,
  type ShownCell,
} from "./grid-model.ts";

function focusEditor(input: HTMLInputElement | null): void {
  input?.focus();
  input?.select();
}

export function EditingCell({
  cell,
  text,
  onFinish,
}: {
  readonly cell: Coordinate;
  readonly text: string;
  readonly onFinish: (edit: CellEdit | null, move: boolean) => void;
}): React.JSX.Element {
  const closed = useRef(false);
  const [draft, setDraft] = useState(text);

  function finish(save: boolean, move: boolean): void {
    if (closed.current) return;
    closed.current = true;
    onFinish(save && draft !== text ? { ...cell, text: draft } : null, move);
  }

  return (
    <input
      ref={focusEditor}
      type="text"
      aria-label={`Edit ${cellName(cell)}`}
      value={draft}
      onChange={(event) => {
        setDraft(event.target.value);
      }}
      onBlur={() => {
        finish(true, false);
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter" || event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          finish(event.key === "Enter", true);
        }
      }}
    />
  );
}

export function WorkbookGridCell({
  cell,
  value,
  selected,
  editing,
  buttonRef,
  onSelect,
  onStart,
  onFinish,
  onComment,
}: {
  readonly cell: Coordinate;
  readonly value: ShownCell;
  readonly selected: boolean;
  readonly editing: boolean;
  readonly buttonRef?: RefCallback<HTMLButtonElement> | undefined;
  readonly onSelect: (cell: Coordinate) => void;
  readonly onStart: (cell: Coordinate) => void;
  readonly onFinish: (edit: CellEdit | null, move: boolean) => void;
  readonly onComment: (
    cell: Coordinate,
    event: React.MouseEvent<HTMLButtonElement>,
  ) => void;
}): React.JSX.Element {
  return (
    <td
      role="gridcell"
      aria-selected={selected}
      aria-readonly={!value.editable}
      data-sheet-column={cell.column}
      data-workbook-writable={value.editable}
      data-workbook-comment={value.hasComment}
    >
      {editing && value.editable ? (
        <EditingCell cell={cell} text={value.input} onFinish={onFinish} />
      ) : (
        <button
          ref={buttonRef}
          type="button"
          data-workbook-cell={cellKey(cell)}
          tabIndex={selected ? 0 : -1}
          title={value.text}
          aria-label={`${cellName(cell)} ${value.text}`.trimEnd()}
          onFocus={() => {
            onSelect(cell);
          }}
          onClick={(event) => {
            onSelect(cell);
            if (value.editable) onStart(cell);
            else onComment(cell, event);
          }}
        >
          {value.text}
        </button>
      )}
    </td>
  );
}
