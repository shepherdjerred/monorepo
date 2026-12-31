/**
 * Reads prices out of the plugin's configuration. Run this file to write
 * `shared/next/items-content.json` again after a shop or quest changes:
 * `bun src/server/queries/items/content.ts` from the package.
 */
import { z } from "zod";
import type {
  ItemSources,
  QuestDelivery,
  ShopOffer,
} from "@shepherdjerred/storm-stats/shared/next/items-catalog.ts";

const PLUGIN = new URL(
  "../../../../../the-storm/server/owned/plugins/TheStorm/",
  import.meta.url,
);
const OUTPUT = new URL(
  "../../../shared/next/items-content.json",
  import.meta.url,
);

const Shop = z.object({
  name: z.string(),
  currency: z.string(),
  entries: z.array(
    z.object({
      item: z.string(),
      quantity: z.number().int().positive(),
      buy: z.number().int().positive().nullable(),
      sell: z.number().int().positive().nullable(),
      dailyLimit: z.number().int().positive().nullable(),
    }),
  ),
});

const Quests = z.object({
  quests: z
    .record(
      z.string(),
      z.object({
        name: z.string(),
        stages: z.record(
          z.string(),
          z.object({ objectives: z.array(z.string()).default([]) }),
        ),
        rewards: z.array(z.string()).default([]),
      }),
    )
    .default({}),
});

/** A plain item. Anything else, such as an enchanted one, is its own thing. */
const ITEM = /^\w+$/u;
const DELIVERY = /^deliver \S+ (\d+) (\S+)$/u;
const CRYSTALS = /^crystals (\d+)$/u;

async function yaml<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  const text = await Bun.file(new URL(path, PLUGIN)).text();
  return schema.parse(Bun.YAML.parse(text));
}

async function files(directory: string): Promise<string[]> {
  const glob = new Bun.Glob("*.yml");
  const found = await Array.fromAsync(
    glob.scan(new URL(directory, PLUGIN).pathname),
  );
  return found.toSorted().map((file) => `${directory}${file}`);
}

type Sources = Map<
  string,
  { offers: ShopOffer[]; deliveries: QuestDelivery[] }
>;

function entry(sources: Sources, item: string) {
  const id = item.toLowerCase();
  const found = sources.get(id) ?? { offers: [], deliveries: [] };
  sources.set(id, found);
  return found;
}

/** Shops that take crystals. Season currencies are not prices in crystals. */
async function addShops(sources: Sources) {
  for (const file of await files("shops/")) {
    const shop = await yaml(file, Shop);
    if (shop.currency !== "CRYSTALS") continue;
    for (const { item, ...offer } of shop.entries) {
      if (ITEM.test(item))
        entry(sources, item).offers.push({ shop: shop.name, ...offer });
    }
  }
}

type Quest = z.infer<typeof Quests>["quests"][string];

/** How many of each item a quest wants, over all its stages. */
function wanted(objectives: readonly string[]): Map<string, number> {
  const items = new Map<string, number>();
  for (const objective of objectives) {
    const [, quantity, item] = DELIVERY.exec(objective) ?? [];
    if (item !== undefined && ITEM.test(item))
      items.set(item, (items.get(item) ?? 0) + Number(quantity));
  }
  return items;
}

function addQuest(sources: Sources, quest: Quest) {
  const objectives = Object.values(quest.stages).flatMap(
    (stage) => stage.objectives,
  );
  const items = wanted(objectives);
  const alone =
    items.size === 1 &&
    objectives.every((objective) => {
      const item = DELIVERY.exec(objective)?.[2];
      return item !== undefined && items.has(item);
    });
  const pays = quest.rewards.reduce(
    (sum, reward) => sum + Number(CRYSTALS.exec(reward)?.[1] ?? 0),
    0,
  );
  for (const [item, quantity] of items)
    entry(sources, item).deliveries.push({
      quest: quest.name,
      quantity,
      pays,
      alone,
    });
}

export async function readPriceContent(): Promise<{
  items: Record<string, ItemSources>;
}> {
  const sources: Sources = new Map();
  await addShops(sources);
  for (const file of await files("quests/")) {
    const { quests } = await yaml(file, Quests);
    for (const quest of Object.values(quests)) addQuest(sources, quest);
  }
  return {
    items: Object.fromEntries(
      [...sources].toSorted(([a], [b]) => a.localeCompare(b)),
    ),
  };
}

if (import.meta.main) {
  const content = await readPriceContent();
  await Bun.write(OUTPUT, `${JSON.stringify(content, null, 2)}\n`);
}
