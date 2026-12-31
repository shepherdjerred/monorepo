import { z } from "zod";
import { DareSqlEvidenceSchema } from "#src/model/dares/dare-contract.ts";

/**
 * The Dare tool results Explore turns into a card.
 *
 * The agent's Dare tools write these and the web app reads them back out of a
 * saved chat, so one schema is used on both sides: a field added, renamed or
 * retired in the tools changes what the card is given at the same moment.
 */

/** What a person can be asked to confirm about a Dare. */
export const DareActionSchema = z.enum([
  "publish",
  "accept",
  "decline",
  "cancel",
]);
export type DareAction = z.infer<typeof DareActionSchema>;

const DareRevisionRefShape = {
  dareId: z.number().int().positive(),
  revision: z.number().int().positive(),
};

export const DareDraftResultSchema = z.object({
  ...DareRevisionRefShape,
  canonicalScoutQl: z.string().min(1),
  queryHash: z.string().min(1),
  originalText: z.string().min(1),
  plainLanguage: z.string().min(1),
  semanticProofPlan: z.string().min(1),
  preview: DareSqlEvidenceSchema,
  sqlIsBinding: z.literal(true),
  targetAliases: z.array(z.string().min(1)).min(1),
});
export type DareDraftResult = z.infer<typeof DareDraftResultSchema>;

export const DareConfirmationResultSchema = z.object({
  ...DareRevisionRefShape,
  intentId: z.uuid(),
  action: DareActionSchema,
  expiresAt: z.iso.datetime(),
  // Absent when the Dare stopped being visible after the intent was made.
  originalText: z.string().min(1).optional(),
  plainLanguage: z.string().min(1).optional(),
  canonicalScoutQl: z.string().min(1).optional(),
  semanticProofPlan: z.string().min(1).optional(),
  sqlIsBinding: z.literal(true).optional(),
  targetAliases: z.array(z.string().min(1)).min(1).optional(),
});

export const DareCardResultSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.enum(["created", "revised"]),
    message: z.string().min(1),
    data: DareDraftResultSchema,
  }),
  z.object({
    kind: z.literal("confirmation_required"),
    message: z.string().min(1),
    data: DareConfirmationResultSchema,
  }),
]);
export type DareCardResult = z.infer<typeof DareCardResultSchema>;
