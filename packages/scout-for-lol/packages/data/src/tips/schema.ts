import { z } from "zod";
import { AbilitySlotSchema } from "#src/data-dragon/ability-facts.ts";
import {
  ChampionIdSchema,
  RuneIdSchema,
  SummonerSpellIdSchema,
} from "#src/model/core/identifiers.ts";
import { LaneSchema } from "#src/model/riot/lane.ts";
import {
  COMBOS_MAX,
  COMBO_REFS_MAX,
  ComboRefSchema,
  ComboSchema,
} from "#src/tips/combos/combo-schema.ts";

/**
 * Generated tips: short, grounded advice written ahead of time by a model and
 * never by users. Two kinds exist: matchup tips for an ordered
 * (champion, opponent, lane) pair and general tips per (champion, lane), plus
 * short keyword glossary entries for tooltips.
 *
 * On disk, beside this module (written by `scripts/pipeline/`, read by
 * `output/champion-reader.ts`):
 *
 * ```
 * generated/champions/<ChampionKey>.json   one champion's general and matchup sets
 * generated/index.json                     champion index and stats
 * generated/glossary.json                  keyword glossary
 * ```
 *
 * `<ChampionKey>` is the Data Dragon key (`MonkeyKing`, `LeeSin`). Every set
 * carries the hash of the grounding facts it was written from.
 */

export const TIP_FILE_SCHEMA_VERSION = 1;

/**
 * The length a tip's own words may take. An official ability name is not
 * counted (some are long, "Flap, Flap, Flap"), so the stored schema allows the
 * names on top, and the validator holds the rest to this.
 */
export const TIP_TEXT_MAX_LENGTH = 160;
export const TIP_TEXT_HARD_MAX_LENGTH = 240;
export const GLOSSARY_DEFINITION_MAX_LENGTH = 200;
/**
 * Tips per set. A generated set has `MIN` to `MAX` tips, as many distinct
 * true ones as the matchup supports. A reader shows a set only when it still
 * has `MIN` tips, so a set the filter thinned below that is hidden.
 */
export const MATCHUP_TIPS_MIN = 3;
export const MATCHUP_TIPS_MAX = 20;
export const GENERAL_TIPS_MIN = 3;
export const GENERAL_TIPS_MAX = 15;

/** Lowercase slug naming a glossary keyword, e.g. `charmed`. */
export const GlossaryIdSchema = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .brand<"GlossaryId">();
export type GlossaryId = z.infer<typeof GlossaryIdSchema>;

/**
 * A fact a tip leans on. Ability cites drive the ability icons beside a tip;
 * `abilityNumber` grounds every number the text states; keyword cites attach
 * glossary tooltips.
 */
export const CiteSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("ability"),
    champion: ChampionIdSchema,
    slot: AbilitySlotSchema,
    name: z.string().min(1),
  }),
  z.strictObject({
    kind: z.literal("abilityNumber"),
    champion: ChampionIdSchema,
    slot: AbilitySlotSchema,
    /** A `dataValues` key of the ability facts, or `cooldown`, `cost` or `range`. */
    field: z.string().min(1),
    values: z.array(z.number()).min(1),
  }),
  z.strictObject({
    kind: z.literal("item"),
    id: z.number().int().positive(),
    name: z.string().min(1),
  }),
  z.strictObject({
    kind: z.literal("spell"),
    id: SummonerSpellIdSchema,
    name: z.string().min(1),
  }),
  z.strictObject({
    kind: z.literal("rune"),
    id: RuneIdSchema,
    name: z.string().min(1),
  }),
  z.strictObject({
    kind: z.literal("keyword"),
    id: GlossaryIdSchema,
  }),
]);
export type Cite = z.infer<typeof CiteSchema>;
export type AbilityCite = Extract<Cite, { kind: "ability" }>;
export type AbilityNumberCite = Extract<Cite, { kind: "abilityNumber" }>;

export const TipSchema = z.strictObject({
  text: z.string().trim().min(1).max(TIP_TEXT_HARD_MAX_LENGTH),
  cites: z.array(CiteSchema),
});
export type Tip = z.infer<typeof TipSchema>;

const InputHashSchema = z.string().regex(/^[0-9a-f]{64}$/);

/**
 * The wiki pages a set was written from, page title to revision id. Absent on
 * sets written before the wiki was used. A wiki edit changes a revision id, so
 * the generator regenerates only the sets that used the edited page.
 */
export const WikiRevisionsSchema = z.record(
  z.string().min(1),
  z.number().int().positive(),
);
export type WikiRevisions = z.infer<typeof WikiRevisionsSchema>;

const GenerationStampSchema = z.strictObject({
  /** SHA-256 of `promptVersion` and the grounding facts; see `input-hash.ts`. */
  inputHash: InputHashSchema,
  promptVersion: z.string().min(1),
  model: z.string().min(1),
  wiki: WikiRevisionsSchema.optional(),
  /**
   * What the grounding held. Absent is version 1 (ability facts, tags and
   * Riot's tips); version 2 adds CommunityDragon ability mechanics and the
   * champion's changes in the recent patches.
   */
  groundingVersion: z.number().int().positive().optional(),
});

export const MatchupTipSetSchema = z
  .strictObject({
    lane: LaneSchema,
    /** The champion the tips are written for. */
    champion: ChampionIdSchema,
    opponent: ChampionIdSchema,
    tips: z.array(TipSchema).min(MATCHUP_TIPS_MIN).max(MATCHUP_TIPS_MAX),
    /** Up to three of the champion's combos in this lane that bear on the matchup. */
    comboRefs: z.array(ComboRefSchema).max(COMBO_REFS_MAX).optional(),
  })
  .extend(GenerationStampSchema.shape)
  .refine((set) => set.champion !== set.opponent, {
    error: "a matchup tip set needs two different champions",
  });
export type MatchupTipSet = z.infer<typeof MatchupTipSetSchema>;

export const GeneralTipSetSchema = z
  .strictObject({
    lane: LaneSchema,
    champion: ChampionIdSchema,
    tips: z.array(TipSchema).min(GENERAL_TIPS_MIN).max(GENERAL_TIPS_MAX),
    /** Well-known combos, tricks, rotations and terrain spots; empty or absent for a simple kit. */
    combos: z.array(ComboSchema).max(COMBOS_MAX).optional(),
  })
  .extend(GenerationStampSchema.shape);
export type GeneralTipSet = z.infer<typeof GeneralTipSetSchema>;

export const GlossaryEntrySchema = z.strictObject({
  id: GlossaryIdSchema,
  /** Display form, e.g. `Charmed`. */
  term: z.string().trim().min(1),
  /** Other forms the tooltip attaches to, e.g. `charm`, `charms`. */
  aliases: z.array(z.string().trim().min(1)),
  definition: z.string().trim().min(1).max(GLOSSARY_DEFINITION_MAX_LENGTH),
  cites: z.array(CiteSchema),
});
export type GlossaryEntry = z.infer<typeof GlossaryEntrySchema>;

function duplicates<T>(values: readonly T[]): T[] {
  const seen = new Set<T>();
  const repeated = new Set<T>();
  for (const value of values) {
    if (seen.has(value)) {
      repeated.add(value);
    }
    seen.add(value);
  }
  return [...repeated];
}

/** `generated/glossary.json`. */
export const GlossaryFileSchema = z
  .strictObject({
    schemaVersion: z.literal(TIP_FILE_SCHEMA_VERSION),
    entries: z.array(GlossaryEntrySchema),
  })
  .superRefine((file, context) => {
    const repeated = duplicates(file.entries.map((entry) => entry.id));
    if (repeated.length > 0) {
      context.addIssue({
        code: "custom",
        path: ["entries"],
        message: `glossary ids appear more than once: ${repeated.join(", ")}`,
      });
    }
  });
export type GlossaryFile = z.infer<typeof GlossaryFileSchema>;

/** Path relative to the `generated/` directory. */
export const GLOSSARY_FILE_PATH = "glossary.json";
