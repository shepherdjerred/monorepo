import type {
  WorkbookInputRequest,
  WorkbookRange,
} from "#shared/workbook-procedures.ts";
import { WorkbookRangeSchema } from "#shared/workbook-procedures.ts";
import type { Workbook, WorkbookOp } from "#shared/workbook.ts";
import type { Database, Tx } from "#infrastructure/database.ts";
import { lockBoardById } from "#application/boards.ts";
import { ArtifactsError } from "#application/errors.ts";
import type { Caller } from "#application/types.ts";
import { findWorkbook } from "./storage.ts";

export function assertAgent(actor: Caller): void {
  if (actor.kind === "human")
    throw new ArtifactsError(
      "FORBIDDEN",
      "Only an agent can publish a workbook or request input",
    );
}

export function assertWorkbookOwner(ownerKey: string, actor: Caller): void {
  assertAgent(actor);
  if (ownerKey !== (actor.workspaceKey ?? actor.key)) {
    throw new ArtifactsError(
      "FORBIDDEN",
      "Only the owning agent workspace can change this workbook",
    );
  }
}

export async function lockWorkbook(tx: Tx, artifactId: string) {
  const artifact = await findWorkbook(tx, artifactId);
  // Match the upload commit lock order so input submission serializes with saves.
  await lockBoardById(tx, artifact.boardId);
  await tx.$queryRaw`SELECT "id" FROM "Artifact" WHERE "id" = ${artifactId} FOR UPDATE`;
  return findWorkbook(tx, artifactId);
}

export function presentWorkbookInput(row: {
  readonly id: string;
  readonly range: unknown;
  readonly prompt: string;
  readonly baseRevision: number;
  readonly savedRevision: number;
  readonly submittedRevision: number | null;
}): WorkbookInputRequest {
  return {
    id: row.id,
    range: WorkbookRangeSchema.parse(row.range),
    prompt: row.prompt,
    baseRevision: row.baseRevision,
    savedRevision: row.savedRevision,
    submittedRevision: row.submittedRevision,
  };
}

export async function findWorkbookInput(
  db: Pick<Database, "workbookInputRequest">,
  artifactId: string,
  id: string,
) {
  const request = await db.workbookInputRequest.findFirst({
    where: { id, artifactId },
  });
  if (request === null)
    throw new ArtifactsError("NOT_FOUND", "Workbook input request not found");
  return presentWorkbookInput(request);
}

export function workbookSheetForRange(
  workbook: Workbook,
  range: WorkbookRange,
) {
  const sheet = workbook.sheets.find(({ id }) => id === range.sheetId);
  if (
    sheet === undefined ||
    range.endRow > sheet.rows.length ||
    range.endColumn > sheet.columns.length
  ) {
    throw new ArtifactsError(
      "BAD_REQUEST",
      "The requested range is outside the workbook sheet",
    );
  }
  return sheet;
}

export function assertRangeEdits(
  range: WorkbookRange,
  operations: readonly WorkbookOp[],
): void {
  for (const operation of operations) {
    if (operation.op !== "set-cells" || operation.sheetId !== range.sheetId) {
      throw new ArtifactsError(
        "FORBIDDEN",
        "Reviewer edits are limited to the requested cell range",
      );
    }
    if (
      operation.cells.some(
        ({ row, column }) =>
          row < range.startRow ||
          row > range.endRow ||
          column < range.startColumn ||
          column > range.endColumn,
      )
    ) {
      throw new ArtifactsError(
        "FORBIDDEN",
        "Reviewer edits are limited to the requested cell range",
      );
    }
  }
}
