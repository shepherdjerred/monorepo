import { Panel } from "@shepherdjerred/storm-theme/react";
import {
  ITEM_RECIPES_API_PATH,
  ItemRecipesResponseSchema,
  type Recipe,
} from "@shepherdjerred/storm-stats/shared/next/items-recipes.ts";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { GameItemLink } from "./item-link.tsx";
import "./recipes.css";

/** A choice of two is spelled out; a longer one names the first and counts the rest. */
function Choice({ anyOf }: { readonly anyOf: readonly string[] }) {
  const [first = "", second] = anyOf;
  return (
    <span>
      <GameItemLink id={first} />
      {second !== undefined && anyOf.length === 2 ? (
        <>
          {" "}
          or <GameItemLink id={second} />
        </>
      ) : null}
      {anyOf.length > 2 ? ` or ${String(anyOf.length - 1)} others` : null}
    </span>
  );
}

function Way({ recipe }: { readonly recipe: Recipe }) {
  return (
    <li>
      <p className="itemsMuted">
        {recipe.smelted ? "In a furnace, makes " : "Makes "}
        {recipe.makes.toLocaleString("en-US")}
      </p>
      <ul>
        {recipe.ingredients.map(({ anyOf, needs }) => (
          <li key={anyOf.join(" ")}>
            <b>{needs.toLocaleString("en-US")}</b>
            <Choice anyOf={anyOf} />
          </li>
        ))}
      </ul>
    </li>
  );
}

/** How to make the item. Nothing when the server has no recipe for it. */
export function ItemRecipes({ id }: { readonly id: string }) {
  const query = useApiQuery(
    `${ITEM_RECIPES_API_PATH}/${id}`,
    ItemRecipesResponseSchema,
  );
  return (
    <QueryRegion query={query} label="Loading recipes">
      {({ recipes }) =>
        recipes.length === 0 ? null : (
          <Panel title="How to make it">
            <ul className="itemsRecipes">
              {recipes.map((recipe) => (
                <Way key={JSON.stringify(recipe)} recipe={recipe} />
              ))}
            </ul>
          </Panel>
        )
      }
    </QueryRegion>
  );
}
