import { z } from "zod";
/** Human-facing finding identifier prefix: `SEC-12`. */
export const FINDING_IDENTIFIER_PREFIX = "SEC-";
export const FINDING_IDENTIFIER_PATTERN = /^SEC-[1-9]\d*$/u;

export function findingIdentifier(number: number): string {
  return `${FINDING_IDENTIFIER_PREFIX}${String(number)}`;
}

/** `SEC-12`, `sec-12`, or `12` → 12. Anything else → null. */
export function parseFindingNumber(value: string): number | null {
  const match = /^(?:sec-)?([1-9]\d*)$/iu.exec(value.trim());
  return match?.[1] === undefined ? null : Number(match[1]);
}
const DecisionActionSchema = z.enum([
  "prioritize",
  "defer",
  "accept",
  "dismiss",
  "reassess",
]);
export const FindingDecisionSchema = z.object({
  evidenceKey: z.string().optional(),
  action: DecisionActionSchema,
  rationale: z.string().trim().min(1).max(2000),
  actor: z.string().min(1),
  until: z.iso.datetime().nullable(),
  at: z.iso.datetime(),
});
export type FindingDecision = z.infer<typeof FindingDecisionSchema>;
export function isScannerArchive(fingerprint: string | null): boolean {
  return (
    fingerprint?.startsWith("trivy:img:") === true ||
    fingerprint?.startsWith("trivy:fs:") === true
  );
}
export const FindingRefSchema = z.string().min(1).max(64);
export const DecideFindingInputSchema = FindingDecisionSchema.pick({
  action: true,
  rationale: true,
})
  .extend({
    ref: FindingRefSchema,
    until: z.iso.datetime().optional(),
    expectedUpdatedAt: z.iso.datetime(),
  })
  .strict()
  .refine(
    (input) =>
      (input.action === "defer" || input.action === "accept") ===
      (input.until !== undefined),
    "Only defer and accept require an expiration",
  );
export type DecideFindingInput = z.input<typeof DecideFindingInputSchema>;
