import { ZodError } from "zod";
import type {
  WorkbookApplyInput,
  WorkbookCreateInput,
  WorkbookReadInput,
  WorkbookView,
} from "#shared/workbook-procedures.ts";
import { calculateWorkbook } from "#shared/workbook-formulas.ts";
import {
  applyWorkbookOps,
  WorkbookOperationError,
} from "#shared/workbook-ops.ts";
import type { Workbook, WorkbookOp } from "#shared/workbook.ts";
import { ArtifactsError } from "#application/errors.ts";
import type { Audit, Deps } from "#application/types.ts";
import type { createUploads } from "#application/uploads.ts";
import {
  assertAgent,
  assertRangeEdits,
  assertWorkbookOwner,
  findWorkbookInput,
  presentWorkbookInput,
} from "./access.ts";
import { createWorkbookInput } from "./input.ts";
import {
  findWorkbook,
  findWorkbookVersion,
  loadWorkbook,
  publishWorkbook,
  uploadKey,
  workbookSheetIds,
} from "./storage.ts";

function editWorkbook(
  workbook: Workbook,
  ops: readonly WorkbookOp[],
  key: string,
): Workbook {
  try {
    return applyWorkbookOps(workbook, ops, workbookSheetIds(key));
  } catch (error) {
    if (!(error instanceof WorkbookOperationError || error instanceof ZodError))
      throw error;
    throw new ArtifactsError(
      "BAD_REQUEST",
      "Workbook edits are invalid: " + error.message,
    );
  }
}

export function createWorkbooks(
  deps: Deps,
  uploads: ReturnType<typeof createUploads>,
) {
  async function read(
    { artifactId, revision }: WorkbookReadInput,
    live = revision === undefined,
  ): Promise<WorkbookView> {
    const artifact = await findWorkbook(deps.db, artifactId);
    const number = revision ?? artifact.currentVersion?.number;
    if (number === undefined)
      throw new Error("A native workbook must have a current version");
    const version = await findWorkbookVersion(deps.db, artifact.id, number);
    const [workbook, inputs] = await Promise.all([
      loadWorkbook(deps.db, version.id),
      deps.db.workbookInputRequest.findMany({
        where: { artifactId, baseRevision: { lte: version.number } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      }),
    ]);
    const versionQuery = live ? "" : `?v=${String(version.number)}`;
    return {
      artifactId,
      versionId: version.id,
      revision: version.number,
      boardSlug: artifact.board.slug,
      title: artifact.title,
      workbook,
      inputRequests: inputs.map((input) => presentWorkbookInput(input)),
      reviewUrl: `${deps.origins.app}/a/${artifactId}${versionQuery}`,
    };
  }

  async function inputRequestFor(
    input: WorkbookApplyInput,
    ownerKey: string,
    audit: Audit,
  ) {
    if (audit.actor.kind !== "human") {
      assertWorkbookOwner(ownerKey, audit.actor);
      if (input.inputRequestId !== undefined)
        throw new ArtifactsError(
          "BAD_REQUEST",
          "Only a reviewer can write on behalf of an input request",
        );
      return null;
    }
    if (input.inputRequestId === undefined)
      throw new ArtifactsError(
        "FORBIDDEN",
        "A reviewer edit requires an input request",
      );
    const request = await findWorkbookInput(
      deps.db,
      input.artifactId,
      input.inputRequestId,
    );
    if (input.expectedRevision < request.baseRevision) {
      throw new ArtifactsError(
        "CONFLICT",
        "The workbook revision predates this input request",
      );
    }
    assertRangeEdits(request.range, input.ops);
    return request;
  }

  return {
    ...createWorkbookInput(deps),
    read,

    async create(
      input: WorkbookCreateInput,
      audit: Audit,
    ): Promise<WorkbookView> {
      assertAgent(audit.actor);
      const committed = await publishWorkbook(deps, uploads, {
        target: {
          board: input.board,
          title: input.title,
          idempotencyKey: uploadKey(audit, input.idempotencyKey),
          expectedCurrentVersionId: null,
        },
        workbook: calculateWorkbook(input.workbook),
        audit,
      });
      return read(
        { artifactId: committed.artifactId, revision: committed.number },
        true,
      );
    },

    async applyOps(
      input: WorkbookApplyInput,
      audit: Audit,
    ): Promise<WorkbookView> {
      const artifact = await findWorkbook(deps.db, input.artifactId);
      const request = await inputRequestFor(input, artifact.ownerKey, audit);
      const previous = await findWorkbookVersion(
        deps.db,
        artifact.id,
        input.expectedRevision,
      );
      const key = uploadKey(audit, input.idempotencyKey);
      const workbook = editWorkbook(
        await loadWorkbook(deps.db, previous.id),
        input.ops,
        key,
      );
      const committed = await publishWorkbook(deps, uploads, {
        target: {
          board: artifact.board.slug,
          artifactId: artifact.id,
          title: artifact.title,
          idempotencyKey: key,
          expectedCurrentVersionId: previous.id,
          note:
            request === null
              ? "Workbook edits"
              : `Workbook input ${request.id}`,
        },
        workbook,
        audit,
        inputRequestId: request?.id,
      });
      return read({
        artifactId: committed.artifactId,
        revision: committed.number,
      });
    },
  };
}
