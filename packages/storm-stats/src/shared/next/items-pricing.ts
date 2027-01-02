import type { ItemSources } from "./items-catalog.ts";

// What one of each item is worth in crystals. The best evidence wins: trades
// between players, then the server's shops, then a similar item, then what it
// is made from. A recipe never replaces any of the first three.

/** Trades before their average outranks the shops. */
const ENOUGH_TRADES = 3;
/** Recipes feed recipes; this is more steps than any chain has. */
const RECIPE_PASSES = 12;
/**
 * Items whose price is set by the shops even when players trade them: diamonds
 * sit halfway between what the Diamond Exchange pays and charges.
 */
const SHOP_PRICED: ReadonlySet<string> = new Set(["diamond"]);

export type Trades = {
  readonly trades: number;
  readonly quantity: number;
  readonly crystals: number;
};

export type Recipe = {
  readonly item: string;
  /** How many one crafting gives. */
  readonly makes: number;
  readonly smelted: boolean;
  /** Each slot takes `needs` of any one of `anyOf`. */
  readonly ingredients: readonly {
    readonly anyOf: readonly string[];
    readonly needs: number;
  }[];
};

export type Basis = "trades" | "shops" | "recipe" | "similar";

export type Price = {
  readonly each: number;
  readonly basis: Basis;
  /** `floor`: a shop pays this. `ceiling`: a shop sells it for this. */
  readonly bound: "about" | "floor" | "ceiling";
  /** For a recipe price, what it was added up from. */
  readonly made?: {
    readonly makes: number;
    readonly smelted: boolean;
    readonly parts: readonly {
      readonly item: string;
      readonly needs: number;
    }[];
  };
};

/** The cheapest a shop sells one, and the most a shop pays for one. */
export function shopPrices({ offers }: ItemSources): {
  readonly charge: number | null;
  readonly pay: number | null;
} {
  const each = offers.map((offer) => ({
    charge: offer.buy === null ? null : offer.buy / offer.quantity,
    pay: offer.sell === null ? null : offer.sell / offer.quantity,
  }));
  const charges = each.flatMap(({ charge }) =>
    charge === null ? [] : [charge],
  );
  const pays = each.flatMap(({ pay }) => (pay === null ? [] : [pay]));
  return {
    charge: charges.length === 0 ? null : Math.min(...charges),
    pay: pays.length === 0 ? null : Math.max(...pays),
  };
}

/** The most crystals a quest gives for one, when it asks for nothing else. */
export function questPay({ deliveries }: ItemSources): number | null {
  const each = deliveries
    .filter(({ alone, pays }) => alone && pays > 0)
    .map(({ pays, quantity }) => pays / quantity);
  return each.length === 0 ? null : Math.max(...each);
}

function fromEvidence(
  id: string,
  sources: ItemSources,
  traded: Trades | undefined,
): Price | null {
  const average =
    traded === undefined || traded.quantity === 0
      ? null
      : traded.crystals / traded.quantity;
  const enough = (traded?.trades ?? 0) >= ENOUGH_TRADES;
  if (average !== null && enough && !SHOP_PRICED.has(id))
    return { each: average, basis: "trades", bound: "about" };
  const { charge, pay } = shopPrices(sources);
  if (charge !== null && pay !== null)
    return { each: (charge + pay) / 2, basis: "shops", bound: "about" };
  if (pay !== null) return { each: pay, basis: "shops", bound: "floor" };
  if (charge !== null)
    return { each: charge, basis: "shops", bound: "ceiling" };
  return average === null
    ? null
    : { each: average, basis: "trades", bound: "about" };
}

const WOODS = "spruce|birch|jungle|acacia|dark_oak|pale_oak|poplar";

/** Items priced like another one that does have a price. */
const SIMILAR: readonly (readonly [RegExp, string])[] = [
  [
    new RegExp(`^(${WOODS}|mangrove|cherry)_log$|^(crimson|warped)_stem$`, "u"),
    "oak_log",
  ],
  [
    new RegExp(`^(${WOODS}|cherry)_sapling$|^mangrove_propagule$`, "u"),
    "oak_sapling",
  ],
  [
    /^(granite|diorite|andesite|tuff|cobbled_deepslate|calcite|basalt|blackstone|netherrack|dirt|gravel|sand|red_sand|cinnabar|end_stone)$/u,
    "cobblestone",
  ],
  [/^(orange|white|pink)_tulip$/u, "red_tulip"],
];

/** The cheapest way to make an item from things that have a price. */
function fromRecipe(
  recipe: Recipe,
  prices: ReadonlyMap<string, Price>,
): Price | null {
  let total = 0;
  const parts: { item: string; needs: number }[] = [];
  for (const { anyOf, needs } of recipe.ingredients) {
    const [cheapest] = anyOf
      .flatMap((item) => {
        const price = prices.get(item);
        return price === undefined || item === recipe.item
          ? []
          : [{ item, each: price.each }];
      })
      .toSorted((a, b) => a.each - b.each);
    if (cheapest === undefined) return null;
    total += cheapest.each * needs;
    parts.push({ item: cheapest.item, needs });
  }
  return {
    each: total / recipe.makes,
    basis: "recipe",
    bound: "about",
    made: { makes: recipe.makes, smelted: recipe.smelted, parts },
  };
}

function addRecipePrices(
  prices: Map<string, Price>,
  recipes: readonly Recipe[],
) {
  for (let pass = 0; pass < RECIPE_PASSES; pass += 1) {
    for (const recipe of recipes) {
      const current = prices.get(recipe.item);
      // Anything better than a recipe stays; a cheaper recipe replaces one.
      if (current !== undefined && current.basis !== "recipe") continue;
      const price = fromRecipe(recipe, prices);
      if (price !== null && price.each < (current?.each ?? Infinity) - 1e-9)
        prices.set(recipe.item, price);
    }
  }
}

/** Every item that has a price, by id. */
export function priceItems({
  items,
  sources,
  trades,
  recipes,
}: {
  readonly items: readonly string[];
  readonly sources: (id: string) => ItemSources;
  /** Trades between players. */
  readonly trades: ReadonlyMap<string, Trades>;
  readonly recipes: readonly Recipe[];
}): ReadonlyMap<string, Price> {
  const prices = new Map<string, Price>();
  for (const id of items) {
    const price = fromEvidence(id, sources(id), trades.get(id));
    if (price !== null) prices.set(id, price);
  }
  for (const [pattern, like] of SIMILAR) {
    const model = prices.get(like);
    if (model === undefined) continue;
    for (const id of items) {
      if (!prices.has(id) && pattern.test(id))
        prices.set(id, { each: model.each, basis: "similar", bound: "about" });
    }
  }
  const known = new Set(items);
  addRecipePrices(
    prices,
    recipes.filter(({ item }) => known.has(item)),
  );
  return prices;
}
