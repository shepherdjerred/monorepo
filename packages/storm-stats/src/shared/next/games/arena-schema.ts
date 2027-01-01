/** The shape of the committed copy of the server's arena files. */
import { z } from "zod";

const count = z.number().int().nonnegative();
const coordinate = z.number().int();
const text = z.string().min(1);

export const MARKER_KINDS = [
  "box",
  "power",
  "runeforge",
  "perk",
  "part",
  "food",
] as const;
export type MarkerKind = (typeof MARKER_KINDS)[number];

const MarkerSchema = z.strictObject({
  kind: z.enum(MARKER_KINDS),
  zone: text,
  x: coordinate,
  z: coordinate,
});
export type PlanMarker = z.infer<typeof MarkerSchema>;

const ZoneSchema = z.strictObject({
  id: text,
  name: text,
  emeralds: count,
  areas: z
    .array(
      z.strictObject({
        x: coordinate,
        z: coordinate,
        width: z.number().int().positive(),
        depth: z.number().int().positive(),
        /** Under another district, so the plan draws it as an outline. */
        below: z.boolean(),
      }),
    )
    .min(1),
});
export type PlanZone = z.infer<typeof ZoneSchema>;

const SurvivalArenaSchema = z.strictObject({
  id: z.enum(["settlement", "rustworks"]),
  name: text,
  maxPlayers: count,
  zones: z.array(ZoneSchema).min(1),
  markers: z.array(MarkerSchema),
});
export type SurvivalArena = z.infer<typeof SurvivalArenaSchema>;
export type SurvivalArenaId = SurvivalArena["id"];

export const ArenaCatalogSchema = z.strictObject({
  colosseum: z.strictObject({
    name: text,
    maxPlayers: count,
    bosses: z.array(z.strictObject({ wave: count, name: text })).min(1),
    vaults: z.array(z.strictObject({ wave: count, crystals: count })).min(1),
    classes: z.array(z.strictObject({ id: text, name: text })).min(1),
  }),
  survivalClasses: z
    .array(
      z.strictObject({ id: text, name: text, ability: text, unlocksAt: count }),
    )
    .min(1),
  survival: z.array(SurvivalArenaSchema).length(2),
});
export type ArenaCatalog = z.infer<typeof ArenaCatalogSchema>;
