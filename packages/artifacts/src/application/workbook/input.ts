import type { SheetCellAnchor } from "#shared/contract.ts";
import { spreadsheetColumnName } from "#shared/workbook-anchors.ts";
import type {
  WorkbookInputRequest,
  WorkbookRange,
  WorkbookRequestInput,
  WorkbookSubmitInput,
} from "#shared/workbook-procedures.ts";
import { transact } from "#infrastructure/database.ts";
import { ArtifactsError } from "#application/errors.ts";
import { recordEvents } from "#application/events.ts";
import { addComment } from "#application/threads.ts";
import type { Audit, Deps } from "#application/types.ts";
import {
  assertWorkbookOwner,
  findWorkbookInput,
  lockWorkbook,
  presentWorkbookInput,
  workbookSheetForRange,
} from "./access.ts";
import {
  findWorkbookVersion,
  loadWorkbook,
  WORKBOOK_ENTRY_PATH,
  workbookSheetIds,
} from "./storage.ts";

function rangeAddress(sheet: string, range: WorkbookRange): string {
  const start = `${spreadsheetColumnName(range.startColumn)}${String(range.startRow)}`;
  const end = `${spreadsheetColumnName(range.endColumn)}${String(range.endRow)}`;
  return `${sheet}!${start}${start === end ? "" : `:${end}`}`;
}

function submissionBody(input: {
  readonly artifactId: string;
  readonly revision: number;
  readonly request: WorkbookInputRequest;
  readonly sheet: string;
  readonly origin: string;
}): string {
  const { artifactId, revision, request, sheet, origin } = input;
  const address = rangeAddress(sheet, request.range).replaceAll(
    /[\\`*_<>~]/gu,
    (mark) => `\\${mark}`,
  );
  const url = `${origin}/a/${artifactId}?v=${String(revision)}`;
  return `Submitted workbook input for ${address} in [revision ${String(revision)}](${url}).`;
}

export function createWorkbookInput(deps: Deps) {
  const { db } = deps;
  return {
    async requestInput(
      input: WorkbookRequestInput,
      audit: Audit,
    ): Promise<WorkbookInputRequest> {
      const id = workbookSheetIds(
        `${input.artifactId}:input:${input.idempotencyKey}`,
      )();
      return transact(db, async (tx) => {
        const artifact = await lockWorkbook(tx, input.artifactId);
        assertWorkbookOwner(artifact.ownerKey, audit.actor);
        const existing = await tx.workbookInputRequest.findUnique({
          where: { id },
        });
        if (existing !== null) {
          if (
            existing.baseRevision !== input.expectedRevision ||
            existing.prompt !== input.prompt ||
            !Bun.deepEquals(existing.range, input.range)
          ) {
            throw new ArtifactsError(
              "CONFLICT",
              "The idempotency key was used for a different input request",
            );
          }
          return presentWorkbookInput(existing);
        }
        if (artifact.currentVersion?.number !== input.expectedRevision) {
          throw new ArtifactsError(
            "CONFLICT",
            "The workbook has advanced to a newer revision",
          );
        }
        const version = await findWorkbookVersion(
          tx,
          artifact.id,
          input.expectedRevision,
        );
        workbookSheetForRange(await loadWorkbook(tx, version.id), input.range);
        const request = await tx.workbookInputRequest.create({
          data: {
            id,
            artifactId: artifact.id,
            range: input.range,
            prompt: input.prompt,
            baseRevision: input.expectedRevision,
            savedRevision: input.expectedRevision,
          },
        });
        await tx.board.update({
          where: { id: artifact.boardId },
          data: { lastActivityAt: deps.now() },
        });
        await recordEvents(tx, [
          {
            boardId: artifact.boardId,
            kind: "workbook.input_requested",
            entityId: request.id,
            actorId: audit.actor.id,
            requestId: audit.requestId,
            payload: {
              artifactId: artifact.id,
              revision: input.expectedRevision,
            },
          },
        ]);
        return presentWorkbookInput(request);
      });
    },

    async submit(
      input: WorkbookSubmitInput,
      audit: Audit,
    ): Promise<WorkbookInputRequest> {
      if (audit.actor.kind !== "human")
        throw new ArtifactsError(
          "FORBIDDEN",
          "Only a human reviewer can submit workbook input",
        );
      const settle = await deps.settings.value("feedbackSettleSeconds");
      return transact(db, async (tx) => {
        const artifact = await lockWorkbook(tx, input.artifactId);
        const request = await findWorkbookInput(
          tx,
          artifact.id,
          input.inputRequestId,
        );
        if (request.savedRevision !== input.revision) {
          throw new ArtifactsError(
            "CONFLICT",
            "Submit the exact revision saved for this input request",
          );
        }
        if (request.submittedRevision !== null) return request;

        const version = await findWorkbookVersion(
          tx,
          artifact.id,
          input.revision,
        );
        const workbook = await loadWorkbook(tx, version.id);
        const { range } = request;
        const sheet = workbookSheetForRange(workbook, range);
        const anchor: SheetCellAnchor = {
          type: "cell",
          path: WORKBOOK_ENTRY_PATH,
          sheetId: sheet.id,
          sheet: sheet.name,
          row: range.startRow,
          column: range.startColumn,
        };
        const now = deps.now();
        const thread = await tx.thread.create({
          data: {
            boardId: artifact.boardId,
            artifactId: artifact.id,
            versionId: version.id,
            anchor,
            createdAt: now,
            createdById: audit.actor.id,
          },
        });
        const body = submissionBody({
          artifactId: artifact.id,
          revision: version.number,
          request,
          sheet: sheet.name,
          origin: deps.origins.app,
        });
        await addComment(tx, thread, { body, settle, now }, audit);
        await recordEvents(tx, [
          {
            boardId: artifact.boardId,
            kind: "thread.created",
            entityId: thread.id,
            actorId: audit.actor.id,
            requestId: audit.requestId,
            payload: { artifactId: artifact.id, threadId: thread.id },
          },
        ]);
        await tx.board.update({
          where: { id: artifact.boardId },
          data: { lastActivityAt: now },
        });
        const submitted = await tx.workbookInputRequest.update({
          where: { id: request.id },
          data: { submittedRevision: input.revision },
        });
        return presentWorkbookInput(submitted);
      });
    },
  };
}
