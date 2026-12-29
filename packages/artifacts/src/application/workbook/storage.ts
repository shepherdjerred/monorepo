import type { CreateUploadRequest } from "#shared/contract.ts";
import { WorkbookSchema, type Workbook } from "#shared/workbook.ts";
import type { Database } from "#infrastructure/database.ts";
import { ArtifactsError } from "#application/errors.ts";
import type { Audit, Deps } from "#application/types.ts";
import { receiveBlob } from "#application/upload-blob.ts";
import type { WorkbookCommit } from "#application/upload-commit.ts";
import type { createUploads } from "#application/uploads.ts";

export const WORKBOOK_ENTRY_PATH = "workbook.json";
export const MAX_WORKBOOK_SNAPSHOT_BYTES = 8 * 1024 * 1024;

type WorkbookDatabase = Pick<Database, "artifact" | "version">;

export async function findWorkbook(db: WorkbookDatabase, artifactId: string) {
  const artifact = await db.artifact.findFirst({
    where: { id: artifactId, kind: "workbook", deletedAt: null },
    include: {
      board: { select: { slug: true } },
      currentVersion: { select: { id: true, number: true } },
    },
  });
  if (artifact === null)
    throw new ArtifactsError("NOT_FOUND", "Workbook not found");
  return artifact;
}

export async function findWorkbookVersion(
  db: WorkbookDatabase,
  artifactId: string,
  revision: number,
) {
  const version = await db.version.findUnique({
    where: { artifactId_number: { artifactId, number: revision } },
    select: { id: true, number: true, purgedAt: true },
  });
  if (version === null)
    throw new ArtifactsError("NOT_FOUND", "Workbook revision not found");
  if (version.purgedAt !== null)
    throw new ArtifactsError("GONE", "Workbook revision was purged");
  return version;
}

export async function loadWorkbook(
  db: Pick<Database, "workbookSnapshot" | "version">,
  versionId: string,
): Promise<Workbook> {
  const snapshot = await db.workbookSnapshot.findUnique({
    where: { versionId },
    select: { document: true },
  });
  if (snapshot === null) {
    const version = await db.version.findUniqueOrThrow({
      where: { id: versionId },
      select: { purgedAt: true },
    });
    if (version.purgedAt !== null)
      throw new ArtifactsError("GONE", "Workbook revision was purged");
    throw new Error("An active workbook revision is missing its snapshot");
  }
  return WorkbookSchema.parse(snapshot.document);
}

/** Derived worksheet IDs and upload keys are stable on an idempotent retry. */
export function uploadKey(audit: Audit, idempotencyKey: string): string {
  const hash = new Bun.CryptoHasher("sha256")
    .update(JSON.stringify([audit.actor.key, idempotencyKey]))
    .digest("hex");
  return `workbook-${hash}`;
}

export function workbookSheetIds(
  key: string,
): () => ReturnType<typeof crypto.randomUUID> {
  let position = 0;
  return () => {
    const hex = new Bun.CryptoHasher("sha256")
      .update(`${key}:${String(position++)}`)
      .digest("hex");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  };
}

export async function publishWorkbook(
  deps: Deps,
  uploads: ReturnType<typeof createUploads>,
  input: {
    readonly target: Pick<
      CreateUploadRequest,
      | "board"
      | "title"
      | "artifactId"
      | "expectedCurrentVersionId"
      | "idempotencyKey"
      | "note"
    >;
    readonly workbook: Workbook;
    readonly audit: Audit;
    readonly inputRequestId?: WorkbookCommit["inputRequestId"];
  },
) {
  const { target, workbook, audit } = input;
  const body = new Blob([JSON.stringify(workbook)]);
  if (body.size > MAX_WORKBOOK_SNAPSHOT_BYTES) {
    throw new ArtifactsError(
      "PAYLOAD_TOO_LARGE",
      "A native workbook snapshot may be at most 8 MiB",
    );
  }
  const sha256 = new Bun.CryptoHasher("sha256")
    .update(await body.arrayBuffer())
    .digest("hex");
  const session = await uploads.create(
    {
      ...target,
      entryPath: WORKBOOK_ENTRY_PATH,
      kind: "workbook",
      files: [
        {
          path: WORKBOOK_ENTRY_PATH,
          sha256,
          size: body.size,
          mediaType: "application/json",
        },
      ],
    },
    audit.actor,
    audit.requestId,
    "workbook",
  );
  if (session.missing.includes(sha256)) {
    await receiveBlob(
      {
        uploadId: session.uploadId,
        store: deps.store,
        recordBlob: (digest, objectKey, size) =>
          uploads.recordBlob(digest, objectKey, size),
        onBytes: (bytes) => {
          deps.metrics.uploadBytes(bytes);
        },
      },
      body.stream(),
      sha256,
      body.size,
    );
  }
  return uploads.commit(session.uploadId, audit.actor, audit.requestId, {
    snapshot: workbook,
    inputRequestId: input.inputRequestId,
  });
}
