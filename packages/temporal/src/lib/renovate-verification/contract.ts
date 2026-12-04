import { createHash } from "node:crypto";
import {
  RankedRenovateUpdateSchema,
  RenovateTargetSchema,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import {
  RENOVATE_VERIFICATION_IMAGE_PATTERN,
  RENOVATE_VERIFICATION_JOB_NAME_PATTERN,
  RENOVATE_VERIFICATION_MAX_REQUEST_BYTES,
  RENOVATE_VERIFICATION_NAMESPACE,
} from "homelab/src/renovate-verification-policy.ts";
import { z } from "zod/v4";

const Sha256 = z.string().regex(/^[a-f0-9]{64}$/u);
const GitSha = z.string().regex(/^[a-f0-9]{40}$/u);
const RepoPath = z
  .string()
  .refine(
    (path) =>
      !/[\\:\p{Cc}]/u.test(path) &&
      path
        .split("/")
        .every((part) => !["", ".", "..", ".git"].includes(part.toLowerCase())),
    "Expected a safe repository-relative file path",
  );
const Candidate = RankedRenovateUpdateSchema.extend({
  id: Sha256,
  targets: z
    .array(RenovateTargetSchema.extend({ filePath: RepoPath }).strict())
    .min(1),
  bake: RankedRenovateUpdateSchema.shape.bake.strict(),
}).strict();

export function verificationHash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export const RenovateVerificationRequestSchema = z
  .strictObject({
    version: z.literal(1),
    baseSha: GitSha,
    patch: z.string().min(1),
    diffSha256: Sha256,
    changedFiles: z.array(RepoPath).min(1),
    candidateIds: z.array(Sha256).min(1),
    candidates: z.array(Candidate).min(1),
    runnerImage: z
      .string()
      .regex(new RegExp(RENOVATE_VERIFICATION_IMAGE_PATTERN, "u")),
  })
  .superRefine((request, context) => {
    const files = new Set(request.changedFiles);
    if (files.size !== request.changedFiles.length) {
      context.addIssue({
        code: "custom",
        path: ["changedFiles"],
        message: "Changed paths must be unique",
      });
    }
    if (
      new Set(request.candidateIds).size !== request.candidateIds.length ||
      request.candidateIds.length !== request.candidates.length ||
      request.candidates.some(
        (candidate, index) => candidate.id !== request.candidateIds[index],
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["candidateIds"],
        message: "Candidate IDs must match the exact ordered candidates",
      });
    }
    if (
      request.candidates.some((candidate) =>
        candidate.targets.some((target) => !files.has(target.filePath)),
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["changedFiles"],
        message: "Patch must cover every ranked target path",
      });
    }
    if (verificationHash(request.patch) !== request.diffSha256) {
      context.addIssue({
        code: "custom",
        path: ["diffSha256"],
        message: "Patch digest does not match",
      });
    }
    if (
      Buffer.byteLength(JSON.stringify(request)) >
      RENOVATE_VERIFICATION_MAX_REQUEST_BYTES
    ) {
      context.addIssue({
        code: "custom",
        path: ["patch"],
        message: "Verification request exceeds the ConfigMap byte limit",
      });
    }
  });
export type RenovateVerificationRequest = z.infer<
  typeof RenovateVerificationRequestSchema
>;

export const RenovateVerificationReceiptSchema = z.strictObject({
  version: z.literal(1),
  baseSha: GitSha,
  diffSha256: Sha256,
  verificationSha256: Sha256,
});
export type RenovateVerificationReceipt = z.infer<
  typeof RenovateVerificationReceiptSchema
>;

export const RenovateVerificationJobIdentitySchema = z.strictObject({
  namespace: z.literal(RENOVATE_VERIFICATION_NAMESPACE),
  name: z
    .string()
    .regex(new RegExp(RENOVATE_VERIFICATION_JOB_NAME_PATTERN, "u")),
  uid: z.uuid(),
  specFingerprint: Sha256,
});
export type RenovateVerificationJobIdentity = z.infer<
  typeof RenovateVerificationJobIdentitySchema
>;
