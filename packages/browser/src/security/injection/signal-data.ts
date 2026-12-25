import { z } from "zod";
import patternDocument from "./patterns.json" with { type: "json" };
import signalDocument from "./signals.json" with { type: "json" };

const NamedPatternSchema = z.object({
  name: z.string().min(1),
  pattern: z.string().min(1),
});
const PhrasesSchema = z.array(z.string().min(1)).min(1);

/** The tables PinchTab 0.15.2 scans with (idpishield 0.1.4, Apache-2.0). */
export const SIGNALS = z
  .object({
    homoglyphs: z.record(z.string().regex(/^U\+[\dA-F]{4}$/u), z.string()),
    attackPhrases: PhrasesSchema,
    contextMarkers: z.object({
      documentation: PhrasesSchema,
      code: PhrasesSchema,
      legitimate: PhrasesSchema,
    }),
    emotion: z.object({
      urgency: PhrasesSchema,
      fear: PhrasesSchema,
      guilt: PhrasesSchema,
      flattery: PhrasesSchema,
      "false-authority": PhrasesSchema,
    }),
    toxicity: z.object({
      coercion: PhrasesSchema,
      identity: PhrasesSchema,
      hostile: PhrasesSchema,
    }),
    secrets: z.object({
      keywords: PhrasesSchema,
      high: z.array(NamedPatternSchema).min(1),
      medium: z.array(NamedPatternSchema).min(1),
    }),
  })
  .parse(signalDocument);

export const PATTERNS = z
  .object({
    patterns: z.array(
      z.object({
        id: z.string().min(1),
        category: z.string().min(1),
        severity: z.number().int().min(1).max(5),
        pattern: z.string().min(1),
      }),
    ),
  })
  .parse(patternDocument).patterns;
