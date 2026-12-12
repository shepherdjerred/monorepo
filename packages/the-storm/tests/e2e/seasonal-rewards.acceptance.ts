import { describe, expect } from "vitest";
import { Vec3 } from "vec3";
import { z } from "zod";
import { test } from "./fixtures.ts";
import { waitForMessage, waitUntil } from "./harness/bot.ts";
import { newcomerSpawn } from "./harness/spawn.ts";

const configPath = z
  .string()
  .min(1)
  .parse(Bun.env["STORM_E2E_SEASONAL_CONFIG"]);
const config = z
  .object({
    events: z.array(
      z.object({
        id: z.string(),
        activities: z.array(
          z.object({
            id: z.string(),
            items: z
              .array(z.object({ x: z.number(), y: z.number(), z: z.number() }))
              .optional(),
          }),
        ),
      }),
    ),
  })
  .parse(Bun.YAML.parse(await Bun.file(configPath).text()));
const hunt = config.events
  .find((event) => event.id === "stormnight")
  ?.activities.find((activity) => activity.id === "jack_o_lanterns");
const items = z
  .array(z.object({ x: z.number(), y: z.number(), z: z.number() }))
  .min(1)
  .parse(hunt?.items);

describe("seasonal commemorative title", () => {
  test("completing Stormnight's hunt unlocks its year-specific title", async ({
    bot,
    rcon,
  }) => {
    await waitUntil(
      "first-join arrival",
      () =>
        Math.abs(bot.entity.position.x - newcomerSpawn.x) < 2 &&
        Math.abs(bot.entity.position.z - newcomerSpawn.z) < 2,
      30_000,
    );
    const year = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Los_Angeles",
      year: "numeric",
    }).format(new Date());
    const unlocked = waitForMessage(
      bot,
      new RegExp(`Unlocked title Stormnight ${year}`, "u"),
      90_000,
    );
    for (const item of items) {
      await rcon.command(
        `tp ${bot.username} ${(item.x + 0.5).toString()} ${item.y.toString()} ${(item.z + 2.5).toString()}`,
      );
      await waitUntil(
        "hunt arrival",
        () =>
          bot.entity.position.distanceTo(
            new Vec3(item.x + 0.5, item.y, item.z + 2.5),
          ) < 0.5,
        20_000,
      );
      const position = new Vec3(item.x + 0.5, item.y, item.z + 0.5);
      await waitUntil(
        "hunt interaction",
        () =>
          Object.values(bot.entities).some(
            (entity) =>
              entity.name === "interaction" &&
              entity.position.distanceTo(position) < 0.6,
          ),
        20_000,
      );
      const entity = Object.values(bot.entities).find(
        (candidate) =>
          candidate.name === "interaction" &&
          candidate.position.distanceTo(position) < 0.6,
      );
      if (entity === undefined) throw new Error("Hunt interaction disappeared");
      const found = waitForMessage(bot, /found|already/u, 20_000);
      await bot.activateEntity(entity);
      await found;
    }
    const message = await unlocked;
    expect(message[0]).toContain(`Stormnight ${year}`);
  });
});
