import { Banner, ButtonLink, State, Tabs } from "@shepherdjerred/console-ui";
import { ExternalLinkIcon } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import type { SheetCellAnchor } from "@shepherdjerred/artifacts/contract";
import type { ThreadView } from "#shared/procedures.ts";
import type { WorkbookView } from "#shared/workbook-procedures.ts";
import { parseWorkbookRange, type WorkbookSheet } from "#shared/workbook.ts";
import type { AnchorAdapter, ReviewState } from "#client/viewers/types.ts";
import type { WorkbookReference } from "#client/viewers/markdown/remark-workbook.ts";
import { sheetThreads, WorkbookCellComments } from "./comments.tsx";
import { WorkbookGrid } from "./grid.tsx";
import {
  cellKey,
  containsCell,
  type Bounds,
  type CellEdit,
  type Coordinate,
  type ShownCell,
} from "./grid-model.ts";
import { WorkbookInputs } from "./input-requests.tsx";
import { useSaveQueue } from "./save-queue.ts";
import "#client/styles/spreadsheet.css";
import "#client/styles/workbook.css";

type PanelProps = {
  readonly view: WorkbookView;
  readonly path: string;
  readonly reference?: WorkbookReference | undefined;
  readonly label?: React.ReactNode;
  readonly readOnly: boolean;
  readonly isPreview: boolean;
  readonly stale: boolean;
  readonly reload: () => void;
  readonly threads: readonly ThreadView[];
  readonly review?: ReviewState | null | undefined;
  readonly adapterRef?: { current: AnchorAdapter | null } | undefined;
  readonly onViewChange: () => void;
};

function sheetBounds(
  sheet: WorkbookSheet,
  reference: WorkbookReference | undefined,
): Bounds | null {
  if (reference === undefined)
    return {
      startRow: 1,
      endRow: sheet.rows.length,
      startColumn: 1,
      endColumn: sheet.columns.length,
    };
  const range = parseWorkbookRange(reference.range);
  if (
    range === null ||
    range.endRow > sheet.rows.length ||
    range.endColumn > sheet.columns.length
  )
    return null;
  return range;
}

function targetForSheet(
  reveal: SheetCellAnchor | null,
  sheet: WorkbookSheet,
): SheetCellAnchor | null {
  return reveal?.sheetId === sheet.id || reveal?.sheet === sheet.name
    ? reveal
    : null;
}

function WorkbookToolbar({
  view,
  sheet,
  reference,
  label,
  onTab,
}: Pick<PanelProps, "view" | "reference" | "label"> & {
  readonly sheet: WorkbookSheet;
  readonly onTab: (id: string) => void;
}): React.JSX.Element {
  if (reference === undefined) {
    return (
      <div className="ar-workbook-toolbar">
        <div className="ar-sheet-tabs">
          <Tabs
            label="Workbook sheets"
            value={sheet.id}
            onChange={onTab}
            options={view.workbook.sheets.map(({ id, name }) => ({
              value: id,
              label: name,
            }))}
          />
        </div>
      </div>
    );
  }
  const href = `/a/${view.artifactId}${reference.revision === undefined ? "" : `?v=${String(reference.revision)}`}`;
  return (
    <div className="ar-workbook-toolbar">
      <div>
        <strong>{label ?? view.title}</strong>
        <span>
          {sheet.name} · {reference.range}
        </span>
      </div>
      <ButtonLink href={href} target="_blank" rel="noreferrer">
        <ExternalLinkIcon aria-hidden="true" /> Open workbook
      </ButtonLink>
    </div>
  );
}

export function WorkbookPanel(props: PanelProps): React.JSX.Element {
  const { view, reference } = props;
  const [tab, setTab] = useState<string | null>(null);
  const [reveal, setReveal] = useState<SheetCellAnchor | null>(null);
  const onReveal = useCallback(
    (anchor: SheetCellAnchor) => {
      setTab(
        anchor.sheetId ??
          view.workbook.sheets.find((sheet) => sheet.name === anchor.sheet)
            ?.id ??
          null,
      );
      setReveal(anchor);
    },
    [view.workbook.sheets],
  );
  const sheet =
    reference === undefined
      ? (view.workbook.sheets.find((candidate) => candidate.id === tab) ??
        view.workbook.sheets[0])
      : view.workbook.sheets.find(
          (candidate) =>
            candidate.name.toUpperCase() === reference.sheet.toUpperCase(),
        );
  const bounds = useMemo(
    () => (sheet === undefined ? null : sheetBounds(sheet, reference)),
    [sheet, reference],
  );
  if (sheet === undefined)
    return <State kind="empty">This workbook sheet is unavailable.</State>;
  if (bounds === null)
    return (
      <State kind="error">The embedded range is outside this sheet.</State>
    );
  return (
    <WorkbookEditor
      {...props}
      sheet={sheet}
      bounds={bounds}
      reveal={reveal}
      onReveal={onReveal}
      onTab={(next) => {
        setReveal(null);
        setTab(next);
      }}
    />
  );
}

function WorkbookEditor({
  view,
  path,
  sheet,
  bounds,
  reference,
  label,
  readOnly,
  stale,
  reload,
  threads,
  review,
  adapterRef,
  onViewChange,
  reveal,
  onReveal,
  isPreview,
  onTab,
}: PanelProps & {
  readonly sheet: WorkbookSheet;
  readonly bounds: Bounds;
  readonly reveal: SheetCellAnchor | null;
  readonly onReveal: (anchor: SheetCellAnchor) => void;
  readonly onTab: (id: string) => void;
}): React.JSX.Element {
  const [selection, setSelection] = useState<{
    sheetId: string;
    cell: Coordinate;
  } | null>(null);
  const [issue, showError] = useState<string | null>(null);
  const queue = useSaveQueue(view);
  const inputRequests = readOnly
    ? []
    : view.inputRequests.filter(({ range }) => range.sheetId === sheet.id);
  const open = inputRequests.filter(
    (request) => request.submittedRevision === null,
  );
  const cells = useMemo(
    () => new Map(sheet.cells.map((cell) => [cellKey(cell), cell])),
    [sheet.cells],
  );
  const comments = useMemo(
    () => sheetThreads(threads, sheet.id, sheet.name),
    [threads, sheet.id, sheet.name],
  );
  const commented = useMemo(
    () =>
      new Set(
        comments.flatMap(({ anchor }) =>
          anchor.type === "cell" ? [cellKey(anchor)] : [],
        ),
      ),
    [comments],
  );
  const editingAllowed =
    !readOnly && review?.commentMode !== true && queue.problem === null;
  const selected = selection?.sheetId === sheet.id ? selection.cell : null;

  function readCell(cell: Coordinate): ShownCell {
    const key = cellKey(cell);
    const current = cells.get(key);
    const draft = queue.dirty.get(`${sheet.id}:${key}`);
    return {
      text:
        draft ??
        String(
          (current?.value === undefined ? current?.input : current.value) ?? "",
        ),
      input: draft ?? String(current?.input ?? ""),
      editable:
        editingAllowed &&
        open.some((request) => containsCell(request.range, cell)),
      hasComment: commented.has(key),
    };
  }

  function change(edits: readonly CellEdit[]): void {
    if (!editingAllowed) return;
    const request = open.find(({ range }) =>
      edits.every((cell) => containsCell(range, cell)),
    );
    if (request === undefined) {
      showError("Edit cells within a single requested input range.");
      return;
    }
    if (edits.some(({ text }) => text.length > 32_767)) {
      showError("A cell can hold up to 32,767 characters.");
      return;
    }
    showError(null);
    queue.enqueue(request, edits);
  }

  const target = targetForSheet(reveal, sheet);
  const embedded = reference !== undefined;
  return (
    <div className="ar-workbook" data-embedded={embedded}>
      <WorkbookToolbar
        view={view}
        sheet={sheet}
        reference={reference}
        label={label}
        onTab={onTab}
      />
      {stale && (
        <Banner severity="warning" role="status">
          Showing the last available workbook. The refresh failed.
        </Banner>
      )}
      {issue !== null && (
        <Banner severity="warning" role="status">
          {issue}
        </Banner>
      )}
      <WorkbookGrid
        key={`grid:${sheet.id}`}
        path={path}
        sheet={sheet.name}
        sheetId={sheet.id}
        bounds={bounds}
        readCell={readCell}
        onChanges={change}
        showError={showError}
        onSelection={(cell) => {
          setSelection({ sheetId: sheet.id, cell });
        }}
        adapterRef={adapterRef}
        reveal={target}
        onReveal={onReveal}
        onViewChange={onViewChange}
        review={review}
        fitRange={embedded}
      />
      {!readOnly && (
        <WorkbookInputs
          view={view}
          requests={inputRequests}
          queue={queue}
          reload={reload}
        />
      )}
      {embedded && !isPreview && (
        <WorkbookCellComments
          key={`comments:${sheet.id}`}
          view={view}
          sheet={sheet.name}
          sheetId={sheet.id}
          selected={selected}
          threads={comments}
          editable
        />
      )}
    </div>
  );
}
