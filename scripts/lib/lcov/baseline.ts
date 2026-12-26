/** `.coverage-baseline.json`: its shape and how to read it. */
import path from "node:path";
import { z } from "zod";

export const BASELINE_FILE = ".coverage-baseline.json";

export const METRICS = ["lines", "functions"] as const;

/**
 * Tests with no coverage collector: three `ci-tests.json` runners, and two
 * languages whose tests run outside a runner of their own.
 */
export const UNMEASURED_KINDS = [
  "cargo",
  "command",
  "gradle",
  "python",
  "swift",
] as const;

const PercentSchema = z
  .number()
  .min(0)
  .max(100)
  .refine((value) => Math.round(value * 10) / 10 === value, {
    message: "must have at most one decimal",
  });

const ReasonSchema = z.string().trim().min(1);

const BaselineEntrySchema = z
  .object({
    lines: PercentSchema,
    /** Absent only when every report is a Go profile, which has no functions. */
    functions: PercentSchema.optional(),
    /** Why the figures were last lowered. */
    reason: ReasonSchema.optional(),
  })
  .strict();

export const CoverageBaselineSchema = z
  .object({
    workspaces: z.record(z.string().min(1), BaselineEntrySchema),
    /** Workspaces with tests but nothing to measure: package to reason. */
    exemptions: z.record(z.string().min(1), ReasonSchema).default({}),
    /** Tests in any workspace that no figure covers: kind to reason. */
    unmeasured: z
      .partialRecord(z.enum(UNMEASURED_KINDS), ReasonSchema)
      .default({}),
  })
  .strict();

export type BaselineEntry = z.infer<typeof BaselineEntrySchema>;
export type CoverageBaseline = z.infer<typeof CoverageBaselineSchema>;

/** Measures one workspace, then records its figures. */
export function recordCommand(packageName: string): string {
  return `bun run verify:coverage -- --filter=${packageName} && bun scripts/tools/coverage-ratchet.ts --update --filter=${packageName}`;
}

export async function readCoverageBaseline(
  repositoryRoot: string,
): Promise<CoverageBaseline> {
  return CoverageBaselineSchema.parse(
    await Bun.file(path.join(repositoryRoot, BASELINE_FILE)).json(),
  );
}
