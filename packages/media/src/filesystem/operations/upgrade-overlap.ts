import nodePath from "node:path";
import { contentIO } from "#filesystem/content-io.ts";
import type { ContentProof } from "#filesystem/content-proof.ts";
import type { OperationLocks } from "#filesystem/operation-locks.ts";
import {
  exists,
  outside,
  safePath,
  syncDirectory,
} from "#filesystem/operations-io.ts";
import {
  DigestSchema,
  FileOperationConflict,
  IdSchema,
  type FileOperationManifest,
  type ImportFile,
  type MediaFileRoots,
} from "#filesystem/operations-types.ts";
import {
  assertPublicationJournalIdentity,
  durablePublicationJournal,
} from "#filesystem/publication-proof/journal.ts";

type OverlapContext = {
  roots: MediaFileRoots;
  locks: OperationLocks;
  proof: ContentProof;
  assertActive: () => void;
  authorize: (manifest: FileOperationManifest) => Promise<void>;
};
type ExposureAction = "expose" | "abort" | "retire";

/** Link or retire a temporary Plex alias without changing the native import
 * journal, staged name, or permanent serving path. */
export async function updateStagedImportExposure(
  context: OverlapContext,
  input: ImportFile,
  aliasPath: string,
  action: ExposureAction,
): Promise<void> {
  IdSchema.parse(input.operationId);
  DigestSchema.parse(input.sha256);
  if (input.previousSha256 !== undefined)
    DigestSchema.parse(input.previousSha256);
  const { roots, locks, proof, assertActive } = context;
  const reference =
    action === "retire"
      ? { root: "library" as const, path: input.libraryPath }
      : { root: "control" as const, path: `staging/${input.operationId}` };
  const [source, canonical, visible, proven] = await Promise.all([
    safePath(roots.downloads, input.downloadPath, false),
    safePath(roots.library, input.libraryPath, false),
    safePath(roots.library, aliasPath, false),
    safePath(roots[reference.root], reference.path, false),
  ]);
  const normalizedAlias = visible.normalize().toLowerCase();
  const normalizedControl = roots.control.normalize().toLowerCase();
  if (
    normalizedAlias === canonical.normalize().toLowerCase() ||
    !outside(nodePath.relative(normalizedControl, normalizedAlias))
  )
    throw new FileOperationConflict(
      "Plex exposure requires a distinct visible alias",
    );
  const expected: FileOperationManifest = {
    version: 1,
    operationId: input.operationId,
    kind: "import",
    source,
    target: canonical,
    sha256: input.sha256,
    previousSha256: input.previousSha256 ?? null,
    phase: action === "retire" ? "complete" : "staged",
  };
  await locks.withContentPaths(
    [reference, { root: "library", path: aliasPath }],
    proof,
    async () => {
      assertActive();
      const journalPath = await safePath(
        roots.control,
        `journal/${input.operationId}.json`,
        false,
      );
      if (!(await exists(journalPath)))
        throw new FileOperationConflict(
          "Plex overlap requires its staged import journal",
        );
      const journal = await durablePublicationJournal(roots, expected);
      if (journal.raw !== JSON.stringify(expected))
        throw new FileOperationConflict(
          "Plex overlap requires its literal staged journal",
        );
      const owned = await proof.verifiedFile(proven);
      if (owned.sha256 !== input.sha256)
        throw new FileOperationConflict(
          "Plex exposure reference content changed",
        );
      await context.authorize(expected);
      await assertPublicationJournalIdentity(roots, journal);
      await proof.digest(proven);
      const aliasDigest = await proof.digest(visible);
      if (aliasDigest !== null) {
        const alias = await proof.verifiedFile(visible);
        if (alias.dev !== owned.dev || alias.ino !== owned.ino)
          throw new FileOperationConflict(
            "Plex exposure path contains a foreign file",
          );
      }
      assertActive();
      await setExposureState(
        context,
        { source: proven, alias: visible, present: aliasDigest !== null },
        action,
      );
      await assertPublicationJournalIdentity(roots, journal);
      assertActive();
    },
    [input.operationId],
  );
}

async function setExposureState(
  { proof, assertActive }: OverlapContext,
  {
    source,
    alias,
    present,
  }: { source: string; alias: string; present: boolean },
  action: ExposureAction,
) {
  if (present !== (action === "expose")) {
    const content = contentIO(proof, () => Promise.resolve(), assertActive);
    if (action === "expose") await content.link(source, alias);
    else await content.unlink(alias);
  }
  // A retry also makes the observed directory entry (or absence) durable.
  await syncDirectory(nodePath.dirname(alias), assertActive);
}
