/** The format of a declaration in `config/large-changes/`. */

import { z } from "zod";

export const CHECK_NAME = "check-large-change";
export const DECLARATIONS_DIR = "config/large-changes";

/** What happened to one command: how it ended, or why it could not run. */
const OutcomeSchema = z.union([
  z.strictObject({ result: z.string().trim().min(10) }),
  z.strictObject({ notRun: z.string().trim().min(20) }),
]);

const DeclarationSchema = z.strictObject({
  version: z.literal(1),
  /** What couples the parts, and which split was considered. */
  whyNotSplit: z.string().trim().min(100),
  addedSourceLines: z.number().int().nonnegative(),
  createdWorkspaces: z.array(z.string().min(1)),
  /**
   * Pull requests skip the extended and browser tiers, so this states what ran
   * and why the rest did not; "runs nightly" with enough detail is a reason.
   */
  checks: z.strictObject({
    "bun run verify": OutcomeSchema,
    "bun run verify:extended": OutcomeSchema,
    "bun run e2e:affected": OutcomeSchema,
  }),
});
export type Declaration = Readonly<z.output<typeof DeclarationSchema>>;

export const LOCAL_CHECKS = Object.keys(DeclarationSchema.shape.checks.shape);

/** The declaration in `text`, or what is wrong with it. */
export function parseDeclaration(
  text: string,
): { declaration: Declaration } | { problem: string } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    return { problem: String(error) };
  }
  const parsed = DeclarationSchema.safeParse(json);
  return parsed.success
    ? { declaration: parsed.data }
    : { problem: z.prettifyError(parsed.error) };
}
