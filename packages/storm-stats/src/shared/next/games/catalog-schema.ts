import { z } from "zod";

export const KIT_CATEGORIES = ["CLASSIC", "RANGED", "TACTICAL"] as const;

export const GameCatalogSchema = z.strictObject({
  kits: z.array(
    z.strictObject({
      id: z.string(),
      name: z.string(),
      category: z.enum(KIT_CATEGORIES),
    }),
  ),
  maps: z.array(z.strictObject({ id: z.string(), name: z.string() })),
});
export type GameCatalog = z.infer<typeof GameCatalogSchema>;
