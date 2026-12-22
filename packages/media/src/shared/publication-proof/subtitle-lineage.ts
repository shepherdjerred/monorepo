import { z } from "zod";
import { createFileIdentitySchema } from "#shared/native-subtitles.ts";
import { PublicationHashSchema, PublicationJournalSchema } from "./effects.ts";

const Path = z.string().min(1).max(4096);
const Identity = createFileIdentitySchema(32);

export const SubtitleLineageFileSchema = z.strictObject({
  canonicalPath: Path,
  expectedChecksum: PublicationHashSchema.nullable(),
});
export const SubtitleLineageJournalSchema = z.strictObject({
  operationId: z.string().regex(/^[\w-]{1,100}$/u),
  kind: z.enum(["import", "rollback", "restore", "purge"]),
  source: Path,
  target: Path,
  sha256: PublicationHashSchema,
  previousSha256: PublicationHashSchema.nullable(),
});
export const SubtitleLineageEvidenceFileSchema = z.union([
  z.strictObject({
    canonicalPath: Path,
    sha256: z.null(),
    identity: z.null(),
    absentAncestors: Identity.shape.ancestors,
  }),
  z.strictObject({
    canonicalPath: Path,
    sha256: PublicationHashSchema,
    identity: Identity,
    absentAncestors: z.array(Identity.shape.ancestors.element).length(0),
  }),
]);
export type SubtitleLineageFile = z.infer<typeof SubtitleLineageFileSchema>;
export type SubtitleLineageJournal = z.infer<
  typeof SubtitleLineageJournalSchema
>;

/** Later caption authority is separate from the immutable video compensation grant. */
export const PublicationSubtitleLineageSchema = z.strictObject({
  baselineHash: PublicationHashSchema,
  currentHash: PublicationHashSchema,
  historyHash: PublicationHashSchema,
  replacements: z
    .array(z.strictObject({ beforeId: z.uuid(), afterId: z.uuid() }))
    .max(100),
  artifactIdentities: z
    .array(
      z.strictObject({
        canonicalPath: Path,
        identity: z.strictObject({
          device: z.string().regex(/^\d+$/u),
          inode: z.string().regex(/^\d+$/u),
          mtimeNs: z.string().regex(/^-?\d+$/u),
          sizeBytes: z.string().regex(/^\d+$/u),
          checksum: PublicationHashSchema,
        }),
      }),
    )
    .max(202),
  files: z.array(SubtitleLineageFileSchema).max(202),
  journals: z.array(SubtitleLineageJournalSchema).max(202),
  installations: z
    .array(
      z.strictObject({
        subtitleId: z.uuid(),
        journals: z.array(SubtitleLineageJournalSchema).min(1).max(100),
      }),
    )
    .max(100),
});
export type PublicationSubtitleLineage = z.infer<
  typeof PublicationSubtitleLineageSchema
>;

export const PublicationSubtitleEvidenceSchema = z.strictObject({
  lineageHash: PublicationHashSchema,
  files: z.array(SubtitleLineageEvidenceFileSchema).max(202),
  journals: z.array(PublicationJournalSchema).max(302),
});
export type PublicationSubtitleEvidence = z.infer<
  typeof PublicationSubtitleEvidenceSchema
>;
