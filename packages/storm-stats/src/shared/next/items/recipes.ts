import { z } from "zod";

/** One item's recipes are at this path plus `/:id`. */
export const ITEM_RECIPES_API_PATH = "/api/v1/items/recipes";

/** One way to make an item. Each ingredient takes `needs` of any one of `anyOf`. */
export const RecipeSchema = z.strictObject({
  makes: z.number().int().positive(),
  smelted: z.boolean(),
  ingredients: z
    .array(
      z.strictObject({
        anyOf: z.array(z.string()).min(1),
        needs: z.number().int().positive(),
      }),
    )
    .min(1),
});
export type Recipe = z.infer<typeof RecipeSchema>;

export const ItemRecipesResponseSchema = z.strictObject({
  recipes: z.array(RecipeSchema),
});
export type ItemRecipesResponse = z.infer<typeof ItemRecipesResponseSchema>;
