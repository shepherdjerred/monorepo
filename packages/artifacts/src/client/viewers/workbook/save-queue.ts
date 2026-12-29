import { useRef, useState } from "react";
import type {
  WorkbookApplyInput,
  WorkbookInputRequest,
  WorkbookView,
} from "#shared/workbook-procedures.ts";
import type { WorkbookCellValue } from "#shared/workbook.ts";
import { useSaveWorkbook, workbookErrorCode } from "./api.ts";
import { cellKey, containsCell, type CellEdit } from "./grid-model.ts";

const NUMBER = /^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/iu;

export function inputValue(text: string): WorkbookCellValue {
  if (text === "") return null;
  if (text === "TRUE") return true;
  if (text === "FALSE") return false;
  const numeric = Number(text);
  return NUMBER.test(text) && Number.isFinite(numeric) ? numeric : text;
}

type Batch = {
  readonly edits: readonly CellEdit[];
  readonly key: string;
  readonly sheetId: string;
  readonly requestId: string;
  expectedRevision: number | null;
};

function applyInput(
  artifactId: string,
  batch: Batch,
  revision: number,
): WorkbookApplyInput {
  return {
    artifactId,
    expectedRevision: revision,
    inputRequestId: batch.requestId,
    idempotencyKey: batch.key,
    ops: [
      {
        op: "set-cells",
        sheetId: batch.sheetId,
        cells: batch.edits.map(({ row, column, text }) => ({
          row,
          column,
          input: inputValue(text),
        })),
      },
    ],
  };
}

type SaveProblem = { readonly message: string; readonly conflict: boolean };

export type SaveQueue = {
  readonly dirty: ReadonlyMap<string, string>;
  readonly saving: boolean;
  readonly problem: SaveProblem | null;
  readonly enqueue: (
    request: WorkbookInputRequest,
    edits: readonly CellEdit[],
  ) => void;
  readonly retry: () => void;
  readonly discard: () => void;
};

export function useSaveQueue(view: WorkbookView): SaveQueue {
  const save = useSaveWorkbook();
  const batches = useRef<Batch[]>([]);
  const running = useRef(false);
  const latest = useRef(view.revision);
  const [problem, setProblem] = useState<SaveProblem | null>(null);
  const pendingError = useRef<SaveProblem | null>(null);
  const [dirty, setDirty] = useState<ReadonlyMap<string, string>>(new Map());
  const [saving, setSaving] = useState(false);

  function syncDirty(): void {
    const cells = new Map<string, string>();
    for (const batch of batches.current) {
      for (const edit of batch.edits)
        cells.set(`${batch.sheetId}:${cellKey(edit)}`, edit.text);
    }
    setDirty(cells);
  }

  function report(next: SaveProblem | null): void {
    pendingError.current = next;
    setProblem(next);
  }

  async function drain(): Promise<void> {
    if (running.current) return;
    running.current = true;
    setSaving(true);
    try {
      for (
        let next = batches.current[0];
        next !== undefined;
        next = batches.current[0]
      ) {
        next.expectedRevision ??= latest.current;
        const saved = await save.mutateAsync(
          applyInput(view.artifactId, next, next.expectedRevision),
        );
        latest.current = saved.revision;
        batches.current.shift();
        syncDirty();
      }
    } catch (error) {
      const conflict = workbookErrorCode(error) === "CONFLICT";
      report({
        conflict,
        message: conflict
          ? "The workbook changed. Your unsaved cells are still shown."
          : error instanceof Error
            ? error.message
            : "Changes could not be saved.",
      });
    } finally {
      running.current = false;
      setSaving(false);
    }
  }

  return {
    dirty,
    saving,
    problem,
    enqueue(request, edits) {
      if (
        edits.length === 0 ||
        !edits.every((cell) => containsCell(request.range, cell))
      )
        return;
      if (batches.current.length === 0)
        latest.current = Math.max(latest.current, view.revision);
      batches.current.push({
        edits,
        requestId: request.id,
        sheetId: request.range.sheetId,
        key: crypto.randomUUID(),
        expectedRevision: null,
      });
      syncDirty();
      if (pendingError.current === null) void drain();
    },
    retry() {
      report(null);
      void drain();
    },
    discard() {
      if (running.current) return;
      batches.current = [];
      latest.current = view.revision;
      syncDirty();
      report(null);
    },
  };
}
