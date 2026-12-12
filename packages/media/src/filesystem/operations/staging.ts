import nodePath from "node:path";
import { lstat, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { z } from "zod";
import { NativeFileIdentitySchema } from "#shared/native-subtitles.ts";
import { ContentProof } from "#filesystem/content-proof.ts";
import { contentIO } from "#filesystem/content-io.ts";
import type { OperationJournal } from "./journal.ts";
import type { OperationLocks } from "#filesystem/operation-locks.ts";
import {
  assertExclusiveCopyReceipt,
  ExclusiveCopyReceiptSchema,
  requireFileIdentity,
  copyVerifiedExclusive,
  type VerifiedFileProof,
} from "#filesystem/verification.ts";
import {
  copyExclusive,
  exists,
  requireCapacity,
  safePath,
  saveManifest,
  syncDirectory,
  syncFile,
} from "#filesystem/operations-io.ts";
import {
  DigestSchema,
  IdSchema,
  ManifestSchema,
  FileOperationConflict,
  type ImportFile,
  type FileOperationManifest,
  type MediaFileRoots,
} from "#filesystem/operations-types.ts";
import {
  MovieStagingJournalSchema,
  prepareResumableMovie,
} from "./movie-staging.ts";
import { movieContentMeasurements } from "./movie-content.ts";

/** Only the originating FileOperations instance can consume this handle. JSON cannot reconstruct it. */
export type PreparedImport = Readonly<{ operationId: string }>;
/** Only the prepared-copy reader consumes this ACK; ordinary manifests stay literal v1. */
const PreparedImportJournalSchema = ManifestSchema.extend({
  movieStaging: MovieStagingJournalSchema.optional(),
  streamedPartial: ExclusiveCopyReceiptSchema.optional(),
  preparedPartial: z
    .strictObject({
      schemaVersion: z.literal(1),
      sizeBytes: z.string().regex(/^\d+$/u),
      identity: NativeFileIdentitySchema,
    })
    .optional(),
});
type PreparedImportJournal = z.infer<typeof PreparedImportJournalSchema>;
type Prepared = {
  manifest: PreparedImportJournal;
  journalPath: string;
  journalProof: VerifiedFileProof;
  journalContent: ContentProof;
  content: ContentProof;
  partial: string;
  staged: string;
};
type MoviePreparation = Pick<
  Parameters<typeof movieContentMeasurements>[0],
  "verifyPlexExclusion"
>;
type StagingSession = {
  staged: string;
  read: () => Pick<
    Prepared,
    "manifest" | "journalPath" | "journalProof" | "journalContent"
  >;
  save: (
    next: PreparedImportJournal,
    validate?: () => Promise<void>,
  ) => Promise<void>;
};
type CopyIO = {
  requireDigest: (path: string, checksum: string) => Promise<void>;
  unlink: (path: string) => Promise<void>;
};

async function capturePreparedJournal(
  path: string,
  manifest: PreparedImportJournal,
  checkpoint: () => Promise<void>,
) {
  const content = new ContentProof();
  await content.capture(path, checkpoint);
  content.seal();
  const proof = await content.verifiedFile(path);
  const raw = await readFile(path, "utf8");
  if (
    createHash("sha256").update(raw).digest("hex") !== proof.sha256 ||
    raw !== JSON.stringify(manifest)
  )
    throw new FileOperationConflict("Prepared import journal changed");
  await content.digest(path);
  return { content, proof };
}

/** Shared original copy/hash/fsync preparation, always outside database authority locks. */
export async function copyImportPartial(input: {
  source: string;
  partial: string;
  checksum: string;
  content: CopyIO;
  replaceExisting: boolean;
  checkpoint: () => Promise<void>;
}) {
  if (await exists(input.partial)) {
    if (!input.replaceExisting)
      throw new FileOperationConflict(
        "Unproven import partial requires recovery",
      );
    await input.content.unlink(input.partial);
  }
  await copyExclusive(input.source, input.partial, input.checkpoint);
  await input.content.requireDigest(input.partial, input.checksum);
  await syncFile(input.partial);
}

export class ImportStaging {
  private readonly prepared = new WeakMap<PreparedImport, Prepared>();
  constructor(
    private readonly context: {
      roots: MediaFileRoots;
      locks: OperationLocks;
      journal: OperationJournal;
      controlPath: (relative: string) => Promise<string>;
      content: CopyIO;
      contentProof: ContentProof | undefined;
      checkpoint: (phase: string) => Promise<void>;
      minimumFreeBytes: number | undefined;
      beforeEffect: () => void;
    },
  ) {}

  async prepare(
    input: ImportFile,
    movie?: MoviePreparation,
  ): Promise<PreparedImport> {
    IdSchema.parse(input.operationId);
    DigestSchema.parse(input.sha256);
    if (input.previousSha256 !== undefined)
      DigestSchema.parse(input.previousSha256);
    const { roots, locks, journal } = this.context;
    const descriptor = ManifestSchema.parse({
      version: 1,
      operationId: input.operationId,
      kind: "import",
      source: await safePath(roots.downloads, input.downloadPath, false),
      target: await safePath(roots.library, input.libraryPath, true),
      sha256: input.sha256,
      previousSha256: input.previousSha256 ?? null,
      phase: "prepared",
    });
    return locks.withLock(`operation:${input.operationId}`, async () => {
      this.context.beforeEffect();
      const session = await this.openSession(await journal.prepare(descriptor));
      const prepared =
        movie === undefined
          ? await this.prepareLegacy(session)
          : await this.prepareMovie(session, movie);
      const captured = session.read();
      await captured.journalContent.digest(captured.journalPath);
      return this.retainPrepared({
        ...captured,
        staged: session.staged,
        ...prepared,
      });
    });
  }

  private async openSession(
    original: FileOperationManifest,
  ): Promise<StagingSession> {
    const { beforeEffect, checkpoint, controlPath, journal } = this.context;
    if (original.phase === "complete")
      throw new FileOperationConflict(
        "Completed imports require committed readback",
      );
    const journalPath = await controlPath(
      `journal/${original.operationId}.json`,
    );
    let manifest = PreparedImportJournalSchema.parse(
      JSON.parse(await readFile(journalPath, "utf8")),
    );
    if (
      JSON.stringify(ManifestSchema.parse(manifest)) !==
      JSON.stringify(original)
    )
      throw new FileOperationConflict("Prepared import journal changed");
    const capture = () =>
      capturePreparedJournal(journalPath, manifest, () =>
        checkpoint("hashing"),
      );
    let measured = await capture();
    return {
      staged: await controlPath(`staging/${original.operationId}`),
      read: () => ({
        manifest,
        journalPath,
        journalProof: measured.proof,
        journalContent: measured.content,
      }),
      save: async (next, validate) => {
        const canonical = PreparedImportJournalSchema.parse(next);
        beforeEffect();
        await journal.save(canonical, {
          validateBeforeInstall: async () => {
            await measured.content.digest(journalPath);
            await validate?.();
          },
        });
        manifest = canonical;
        measured = await capture();
      },
    };
  }

  private async prepareMovie(session: StagingSession, movie: MoviePreparation) {
    const { manifest } = session.read();
    if (
      manifest.streamedPartial !== undefined ||
      manifest.preparedPartial !== undefined
    )
      return await this.prepareLegacy(session);
    const { checkpoint, beforeEffect, minimumFreeBytes, roots } = this.context;
    if (manifest.phase === "staged") {
      if (manifest.movieStaging !== undefined)
        throw new FileOperationConflict("Invalid staged movie journal");
      const measure = movieContentMeasurements({
        roots,
        verifyPlexExclusion: movie.verifyPlexExclusion,
        operationId: manifest.operationId,
        checkpoint: () => checkpoint("hashing"),
        assertActive: beforeEffect,
      });
      const observed = await measure(
        "control",
        `staging/${manifest.operationId}`,
      );
      if (
        observed?.proof.target !== session.staged ||
        observed.proof.sha256 !== manifest.sha256
      )
        throw new FileOperationConflict("Staged movie checksum changed");
      const content = new ContentProof();
      await content.captureVerified(observed.proof, observed.ancestors);
      content.seal();
      return { content, partial: session.staged };
    }
    return await prepareResumableMovie({
      source: manifest.source,
      staged: session.staged,
      roots,
      checksum: manifest.sha256,
      state: manifest.movieStaging ?? {},
      persist: async (movieStaging, validate) => {
        await session.save({ ...manifest, movieStaging }, validate);
      },
      checkpoint,
      beforeEffect,
      ...(minimumFreeBytes === undefined ? {} : { minimumFreeBytes }),
    });
  }

  private async prepareLegacy(session: StagingSession) {
    const { staged } = session;
    const { manifest } = session.read();
    if (manifest.movieStaging !== undefined)
      throw new FileOperationConflict("Invalid resumable staging journal");
    if (manifest.streamedPartial !== undefined && manifest.phase !== "prepared")
      throw new FileOperationConflict("Invalid streamed partial receipt");
    const partial = `${staged}.partial`;
    const copied = await this.preparePartial(manifest, partial, staged);
    if (copied?.receipt !== undefined) {
      // A fresh invocation can finish the independent target hash after a crash.
      await syncDirectory(nodePath.dirname(partial));
      await session.save(
        { ...manifest, streamedPartial: copied.receipt },
        copied.assertUnchanged,
      );
    }
    const content = new ContentProof();
    await copied?.assertUnchanged();
    for (const path of [partial, staged])
      await content.capture(path, () => this.context.checkpoint("hashing"));
    content.seal();
    await copied?.assertUnchanged();
    if (
      (await content.digest(manifest.phase === "staged" ? staged : partial)) !==
      manifest.sha256
    )
      throw new FileOperationConflict("Prepared import content changed");
    if (manifest.phase === "prepared")
      await this.acknowledgeLegacyPartial(
        session,
        partial,
        content,
        copied?.assertUnchanged,
      );
    return { content, partial };
  }

  private async acknowledgeLegacyPartial(
    session: StagingSession,
    partial: string,
    content: ContentProof,
    validate: (() => Promise<void>) | undefined,
  ) {
    const { manifest } = session.read();
    const identity = await content.reviewIdentity(partial);
    const { sizeBytes } = await content.verifiedFile(partial);
    const acknowledged = manifest.preparedPartial;
    if (acknowledged === undefined) {
      await session.save(
        {
          ...manifest,
          preparedPartial: { schemaVersion: 1, sizeBytes, identity },
        },
        validate,
      );
    } else if (
      acknowledged.sizeBytes !== sizeBytes ||
      JSON.stringify(acknowledged.identity) !== JSON.stringify(identity)
    ) {
      throw new FileOperationConflict(
        "Prepared import partial identity changed",
      );
    }
  }

  private retainPrepared(prepared: Prepared): PreparedImport {
    const handle = Object.freeze({
      operationId: prepared.manifest.operationId,
    });
    this.prepared.set(handle, prepared);
    return handle;
  }

  private async preparePartial(
    manifest: PreparedImportJournal,
    partial: string,
    staged: string,
  ) {
    if (manifest.phase !== "prepared") return null;
    if (await exists(staged))
      throw new FileOperationConflict(
        "Unacknowledged staged artifact requires recovery",
      );
    if (
      (manifest.preparedPartial !== undefined &&
        manifest.streamedPartial === undefined) ||
      this.context.contentProof !== undefined
    )
      await this.context.content.requireDigest(
        manifest.source,
        manifest.sha256,
      );
    if (manifest.streamedPartial !== undefined) {
      const receipt = manifest.streamedPartial;
      const assertUnchanged = () =>
        assertExclusiveCopyReceipt(manifest.source, partial, receipt);
      await assertUnchanged();
      return { assertUnchanged, receipt: undefined };
    }
    if (manifest.preparedPartial !== undefined) return null;
    const source = await lstat(manifest.source);
    await requireCapacity(partial, source.size, this.context.minimumFreeBytes);
    if (await exists(partial))
      throw new FileOperationConflict(
        "Unproven import partial requires recovery",
      );
    if (this.context.contentProof === undefined)
      return copyVerifiedExclusive(manifest.source, partial, {
        checksum: manifest.sha256,
        checkpoint: () => this.context.checkpoint("copying"),
        beforeEffect: this.context.beforeEffect,
      });
    await copyImportPartial({
      source: manifest.source,
      partial,
      checksum: manifest.sha256,
      replaceExisting: false,
      content: this.context.content,
      checkpoint: () => this.context.checkpoint("copying"),
    });
    return null;
  }

  async commit(
    handle: PreparedImport,
    authority: {
      authorize: () => Promise<void>;
      beforeEffect: () => void;
    },
  ): Promise<FileOperationManifest> {
    const prepared = this.prepared.get(handle);
    if (prepared === undefined)
      throw new FileOperationConflict(
        "Foreign or consumed prepared import capability",
      );
    const {
      manifest,
      content,
      partial,
      staged,
      journalPath,
      journalProof,
      journalContent,
    } = prepared;
    const beforeEffect = () => {
      this.context.beforeEffect();
      authority.beforeEffect();
      content.assertActive();
      journalContent.assertActive();
      for (const held of this.context.locks.getStore() ?? []) held();
    };
    return this.context.locks.withContentPaths(
      [
        ...(partial === staged
          ? []
          : [
              {
                root: "control" as const,
                path: `staging/${nodePath.basename(partial)}`,
              },
            ]),
        { root: "control", path: `staging/${manifest.operationId}` },
      ],
      content,
      async () => {
        await requireFileIdentity(journalPath, journalProof);
        await journalContent.digest(journalPath);
        await authority.authorize();
        beforeEffect();
        if (manifest.phase === "staged") {
          this.prepared.delete(handle);
          return manifest;
        }
        const io = contentIO(
          content,
          () => this.context.checkpoint("hashing"),
          beforeEffect,
        );
        if (manifest.movieStaging === undefined) {
          await io.rename(partial, staged);
        } else {
          if ((await content.digest(staged)) === null)
            await content.link(partial, staged, beforeEffect);
          if ((await content.digest(partial)) !== null)
            await io.unlink(partial);
        }
        await syncDirectory(nodePath.dirname(staged), beforeEffect);
        await requireFileIdentity(journalPath, journalProof);
        await journalContent.digest(journalPath);
        const result = { ...manifest, phase: "staged" as const };
        // The acknowledgment names the old partial inode/ctime. Once accepted,
        // ordinary staged/publication journals retain their original literal shape.
        delete result.streamedPartial;
        delete result.preparedPartial;
        delete result.movieStaging;
        await saveManifest(
          journalPath,
          PreparedImportJournalSchema.parse(result),
          {
            validateBeforeInstall: async () => {
              await journalContent.digest(journalPath);
              await content.digest(staged);
            },
            beforeInstall: beforeEffect,
          },
        );
        this.prepared.delete(handle);
        await this.context.checkpoint("staged");
        return result;
      },
      [manifest.operationId],
    );
  }
}
