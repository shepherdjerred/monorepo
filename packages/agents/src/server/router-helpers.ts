import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import type { UpsertPlanInput } from "#shared/contract.ts";
import {
  buildPlanS3Key,
  validatePlanS3Key,
} from "#infrastructure/plan-store.ts";
import {
  AgentNotFoundError,
  PlanNotFoundError,
  WakeupNotFoundError,
  type UpsertPlanRecordInput,
} from "#infrastructure/repository.ts";

const NOT_FOUND_ERROR_CONSTRUCTORS = [
  AgentNotFoundError,
  PlanNotFoundError,
  WakeupNotFoundError,
] as const;

export function mapDomainError(error: unknown): never {
  if (
    NOT_FOUND_ERROR_CONSTRUCTORS.some((errorType) => error instanceof errorType)
  ) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: error instanceof Error ? error.message : String(error),
      cause: error,
    });
  }
  throw error;
}

function validatePlanKeyOrThrow(s3Key: string): void {
  try {
    validatePlanS3Key(s3Key);
  } catch (error: unknown) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: error instanceof Error ? error.message : "Invalid plan S3 key",
      cause: error,
    });
  }
}

function resolveInlinePlanInput(
  input: UpsertPlanInput,
  content: string,
): { readonly record: UpsertPlanRecordInput; readonly content: string } {
  const { content: _content, s3Key, sha256, bytes, ...base } = input;
  const computedSha256 = createHash("sha256")
    .update(content, "utf8")
    .digest("hex");
  const computedBytes = Buffer.byteLength(content, "utf8");
  if (sha256 !== undefined && sha256.toLowerCase() !== computedSha256) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Provided sha256 does not match plan content",
    });
  }
  if (bytes !== undefined && bytes !== computedBytes) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Provided bytes does not match plan content",
    });
  }
  const expectedKey = buildPlanS3Key(input.agentKey, computedSha256);
  if (s3Key !== undefined && s3Key !== expectedKey) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "Inline plan uploads must omit s3Key or match the content-addressed key",
    });
  }
  validatePlanKeyOrThrow(expectedKey);
  return {
    record: {
      ...base,
      s3Key: expectedKey,
      sha256: computedSha256,
      bytes: computedBytes,
    },
    content,
  };
}

export function resolvePlanRecordInput(input: UpsertPlanInput): {
  readonly record: UpsertPlanRecordInput;
  readonly content?: string;
} {
  if (input.content !== undefined) {
    return resolveInlinePlanInput(input, input.content);
  }
  const { content: _content, s3Key, sha256, bytes, ...base } = input;
  if (s3Key === undefined || sha256 === undefined || bytes === undefined) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Provide either content or all of s3Key, sha256, and bytes",
    });
  }
  validatePlanKeyOrThrow(s3Key);
  return { record: { ...base, s3Key, sha256, bytes } };
}
