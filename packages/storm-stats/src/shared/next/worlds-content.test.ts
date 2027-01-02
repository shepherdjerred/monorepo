import path from "node:path";
import { expect, test } from "vitest";
import { z } from "zod";
import {
  CREATIVE_BORDER_RADIUS,
  CREATIVE_PLOT_HALF_WIDTH,
  MOB_LEVEL_BANDS,
  TOWERS,
  mobLevels,
  WORLD_FACTS,
} from "./worlds-content.ts";
import { PLOTS_SENT, WORLD_IDS } from "./worlds.ts";

const CONFIG = path.resolve(
  import.meta.dirname,
  "../../../../the-storm/server/owned/plugins/TheStorm",
);

async function yaml<T>(file: string, schema: z.ZodType<T>): Promise<T> {
  const text = await Bun.file(path.join(CONFIG, file)).text();
  return schema.parse(Bun.YAML.parse(text));
}

test("each world's border is the server's", async () => {
  const { borders } = await yaml(
    "world.yml",
    z.object({
      borders: z.array(z.object({ world: z.string(), size: z.number() })),
    }),
  );
  for (const id of WORLD_IDS) {
    const size = borders.find(({ world }) => world === id)?.size;
    expect(WORLD_FACTS[id].radius, id).toBe((size ?? Number.NaN) / 2);
  }
});

test("mob levels are the server's", async () => {
  const { levels } = await yaml(
    "mobs.yml",
    z.object({
      levels: z.object({
        distanceBands: z.array(
          z.object({ from: z.number(), min: z.number(), max: z.number() }),
        ),
        worlds: z.record(z.string(), z.object({ distanceScale: z.number() })),
      }),
    }),
  );
  expect(levels.distanceBands).toEqual(MOB_LEVEL_BANDS);
  for (const id of WORLD_IDS) {
    expect(WORLD_FACTS[id].mobScale, id).toBe(
      levels.worlds[id]?.distanceScale ?? null,
    );
  }
});

test("the launch towers and Creative's plots are the server's", async () => {
  const skytravel = await yaml(
    "skytravel.json",
    z.object({
      towers: z.array(
        z.object({
          id: z.string(),
          base: z.object({ x: z.number(), z: z.number() }),
        }),
      ),
    }),
  );
  expect(
    skytravel.towers.map(({ id, base }) => ({ id, x: base.x, z: base.z })),
  ).toEqual(TOWERS);
  const creative = await yaml(
    "creative.yml",
    z.object({ borderSize: z.number(), plotWidth: z.number() }),
  );
  expect(CREATIVE_BORDER_RADIUS).toBe(creative.borderSize / 2);
  expect(CREATIVE_PLOT_HALF_WIDTH).toBe(Math.ceil(creative.plotWidth / 2));
});

test("the game sends as many plots as the page says", async () => {
  const sender = await Bun.file(
    path.resolve(
      CONFIG,
      "../../../../plugin/modules/stats/src/main/java/com/shepherdjerred/thestorm/stats/app/StatsBackfillCoordinator.java",
    ),
  ).text();
  expect(sender).toContain(`PLOTS_LIMIT = ${String(PLOTS_SENT)};`);
});

test("old builds and quest givers are counted from the server's content", async () => {
  const { sites } = await yaml(
    "heritage.yml",
    z.object({
      sites: z.array(z.object({ kind: z.string(), world: z.string() })),
    }),
  );
  const givers = new Set<string>();
  const quests = z.object({
    quests: z.record(z.string(), z.object({ giver: z.string().optional() })),
  });
  for await (const file of new Bun.Glob("quests/**/*.yml").scan(CONFIG)) {
    const content = await yaml(file, quests);
    for (const { giver } of Object.values(content.quests)) {
      if (giver !== undefined) givers.add(giver);
    }
  }
  for (const id of WORLD_IDS) {
    expect(WORLD_FACTS[id].oldBuilds, id).toBe(
      sites.filter(({ kind, world }) => kind === "HERITAGE" && world === id)
        .length,
    );
  }
  // Every giver stands in Hearthland.
  expect(WORLD_FACTS.world.questGivers).toBe(givers.size);
});

const strongest = (id: (typeof WORLD_IDS)[number]) =>
  Math.max(...mobLevels(id).map((band) => band.max));

test("Farreach's blurb is still true of the mob levels", () => {
  const radii = WORLD_IDS.map((id) => WORLD_FACTS[id].radius);
  expect(WORLD_FACTS.map2.radius).toBe(Math.max(...radii));
  expect(strongest("map2")).toBeGreaterThan(strongest("frontier"));
  expect(strongest("map2")).toBeGreaterThan(strongest("world"));
});
