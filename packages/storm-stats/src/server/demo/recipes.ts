import type { IngestEvent } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";

/** Made-up recipes, not the game's, so the demo site has some to show. */
export function buildDemoRecipeEvents(
  nowMs: number,
  nextEventId: () => string,
): IngestEvent[] {
  return [
    {
      type: "item_recipes",
      eventId: nextEventId(),
      occurredAt: new Date(nowMs).toISOString(),
      recipes: [
        {
          item: "bread",
          makes: 2,
          smelted: false,
          ingredients: [
            { anyOf: ["apple", "carrot"], needs: 2 },
            { anyOf: ["sugar"], needs: 1 },
          ],
        },
        {
          item: "bread",
          makes: 1,
          smelted: true,
          ingredients: [
            { anyOf: ["oak_log", "birch_log", "spruce_log"], needs: 1 },
          ],
        },
      ],
    },
  ];
}
