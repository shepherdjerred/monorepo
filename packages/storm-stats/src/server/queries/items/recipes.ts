import type { Database } from "bun:sqlite";
import {
  RecipeSchema,
  type ItemRecipesResponse,
} from "@shepherdjerred/storm-stats/shared/next/items-recipes.ts";

type Row = {
  readonly makes: number;
  readonly smelted: number;
  readonly ingredients_json: string;
};

/** How the server makes an item, furnace recipes last. */
export function queryItemRecipes(
  db: Database,
  item: string,
): ItemRecipesResponse {
  const rows = db
    .query<Row, [string]>(
      "SELECT makes, smelted, ingredients_json FROM item_recipes WHERE item = ? ORDER BY smelted, rowid",
    )
    .all(item);
  return {
    recipes: rows.map((row) => {
      const ingredients: unknown = JSON.parse(row.ingredients_json);
      return RecipeSchema.parse({
        makes: row.makes,
        smelted: row.smelted === 1,
        ingredients,
      });
    }),
  };
}
