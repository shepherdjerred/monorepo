import { describe, expect, test } from "vitest";
import { z } from "zod";
import content from "./adventure-content.json";

const PLUGIN = "../../../../the-storm/server/owned/plugins/TheStorm";

async function yaml<T>(file: string, schema: z.ZodType<T>): Promise<T> {
  const path = new URL(`${PLUGIN}/${file}`, import.meta.url);
  return schema.parse(Bun.YAML.parse(await Bun.file(path).text()));
}

const Spells = z.object({
  spells: z.record(
    z.string(),
    z.object({ look: z.object({ name: z.string(), model: z.string() }) }),
  ),
});
const Collections = z.object({
  collections: z.record(z.string(), z.unknown()),
});

describe("the Adventure page's game content", () => {
  test("names every spell and its item as the plugin does", async () => {
    const { spells } = await yaml("spells.yml", Spells);
    const expected = Object.fromEntries(
      Object.entries(spells).map(([id, { look }]) => [
        id,
        {
          name: look.name.replaceAll(/<[^>]*>/gu, ""),
          item: look.model.replace("minecraft:", ""),
        },
      ]),
    );
    expect(content.spells).toEqual(expected);
  });

  test("counts the collections the plugin has", async () => {
    const { collections } = await yaml("collections.yml", Collections);
    expect(content.collections).toBe(Object.keys(collections).length);
  });
});
