import type { Database } from "bun:sqlite";
import type { z } from "zod";
import type { ItemRecipesEventSchema } from "@shepherdjerred/storm-stats/shared/ingest-details.ts";

/** Replaces every stored recipe with the event's. */
export function storeItemRecipes(
  db: Database,
  event: z.infer<typeof ItemRecipesEventSchema>,
): void {
  db.run("DELETE FROM item_recipes");
  const add = db.query(
    "INSERT INTO item_recipes (item, makes, smelted, ingredients_json) VALUES (?, ?, ?, ?)",
  );
  for (const recipe of event.recipes) {
    add.run(
      recipe.item,
      recipe.makes,
      recipe.smelted ? 1 : 0,
      JSON.stringify(recipe.ingredients),
    );
  }
}
