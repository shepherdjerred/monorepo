import { lstat } from "node:fs/promises";
import nodePath from "node:path";
import type { OperationLocks } from "#filesystem/operation-locks.ts";
import { exists, safePath, syncDirectory } from "#filesystem/operations-io.ts";
import type { recordedContentIO } from "#filesystem/publication-proof/recorder.ts";
import type { OperationJournal } from "./journal.ts";
import {
  FileOperationConflict,
  IdSchema,
  DigestSchema,
  type FileOperationManifest,
  type MediaFileRoots,
  type MoveFile,
} from "#filesystem/operations-types.ts";

export type RollbackFile = {
  operationId: string;
  rollbackOperationId: string;
  libraryPath: string;
  sha256: string;
  previousSha256: string;
};

type MoveKind = "quarantine" | "restore";
type MoveContext = {
  roots: MediaFileRoots;
  locks: OperationLocks;
  journal: OperationJournal;
  content: Pick<
    ReturnType<typeof recordedContentIO>,
    "link" | "unlink" | "requireDigest"
  >;
  controlPath: (relative: string) => Promise<string>;
  authorize: (manifest: FileOperationManifest) => Promise<void>;
  checkpoint: (phase: string) => Promise<void>;
};

export function validateRollbackFile(input: RollbackFile) {
  IdSchema.parse(input.operationId);
  IdSchema.parse(input.rollbackOperationId);
  DigestSchema.parse(input.sha256);
  DigestSchema.parse(input.previousSha256);
  if (
    input.operationId === input.rollbackOperationId ||
    input.sha256 === input.previousSha256
  )
    throw new FileOperationConflict(
      "Rollback must identify a distinct version and operation",
    );
}

async function assertSameMoveIdentity(
  source: string,
  target: string,
): Promise<void> {
  const left = await lstat(source);
  const right = await lstat(target);
  if (left.dev !== right.dev || left.ino !== right.ino)
    throw new FileOperationConflict("Move destination already exists");
}

/** The original lexical ordering is shared by both names of a filesystem move. */
function orderedMovePaths(source: string, target: string) {
  const paths = [source, target].sort();
  const first = paths[0];
  const second = paths[1];
  if (first === undefined || second === undefined)
    throw new Error("Missing move paths");
  return { first, second };
}

export async function moveLibraryFile(
  context: MoveContext,
  input: MoveFile,
  kind: MoveKind,
): Promise<FileOperationManifest> {
  IdSchema.parse(input.quarantineId);
  const libraryFile = () =>
    safePath(context.roots.library, input.libraryPath, true);
  const controlFile = () =>
    context.controlPath(`quarantine/${input.quarantineId}`);
  const [source, target] =
    kind === "quarantine"
      ? [await libraryFile(), await controlFile()]
      : [await controlFile(), await libraryFile()];
  const { operationId, sha256 } = input;
  IdSchema.parse(operationId);
  DigestSchema.parse(sha256);
  const { first, second } = orderedMovePaths(source, target);
  const { locks, journal, content, authorize, checkpoint } = context;
  return await locks.withLock(
    `operation:${operationId}`,
    async () =>
      await locks.withLock(
        first,
        async () =>
          await locks.withLock(second, async () => {
            const manifest = await journal.prepare({
              version: 1,
              operationId,
              kind,
              source,
              target,
              sha256,
              previousSha256: null,
              phase: "prepared",
            });
            if (manifest.phase === "complete") {
              await content.requireDigest(target, sha256);
              if (await exists(source))
                throw new FileOperationConflict(
                  "Completed move source was recreated",
                );
              return manifest;
            }
            await authorize(manifest);
            if (await exists(target)) {
              await content.requireDigest(target, sha256);
              if (await exists(source))
                await assertSameMoveIdentity(source, target);
            } else {
              await content.requireDigest(source, sha256);
              await authorize(manifest);
              await content.link(source, target, {
                manifest,
                step: "move_link",
              });
              await syncDirectory(nodePath.dirname(target));
            }
            await checkpoint("move-linked");
            if (await exists(source)) {
              await content.requireDigest(source, sha256);
              await authorize(manifest);
              await content.unlink(source, { manifest, step: "move_unlink" });
              await syncDirectory(nodePath.dirname(source));
            }
            await checkpoint("move-unlinked");
            return await journal.complete(manifest);
          }),
      ),
  );
}
