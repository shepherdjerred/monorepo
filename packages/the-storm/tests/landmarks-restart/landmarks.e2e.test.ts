import { Vec3 } from "vec3";
import { expect } from "vitest";
import { test } from "#e2e/fixtures.ts";
import { restart } from "#e2e/harness/paper/restart.ts";
import { disconnectBot } from "#e2e/harness/bot.ts";
import {
  arm,
  fight,
  goTo,
  hollow,
  inside,
  leave,
  protect,
  refusesMore,
  takePrize,
  watch,
} from "#e2e/harness/skylands/landmarks.ts";

/** In the air, near enough to load the building and too far to be inside it. */
const nearby = new Vec3(-2690, 200, 316);

test("a Root Hollow cut off by a restart starts over and pays once", async ({
  bot,
  rcon,
  server,
  onTestFinished,
}) => {
  const player = bot.username;
  const first = watch(bot);
  await rcon.command(`${inside} run difficulty normal`);
  await rcon.command(`gamemode survival ${player}`);
  await arm(rcon, bot);
  await protect(rcon, bot);
  await goTo(rcon, bot, hollow.floor);
  // Into the second wave, so something is lost when the server stops.
  await fight(
    rcon,
    bot,
    () => first.titles.some((title) => title.includes("Snarers")),
    { centre: hollow.floor, radius: 24, limitMs: 120_000 },
  );
  await leave(rcon, bot, nearby);
  await rcon.command("save-all flush");

  const second = await restart(server, rcon, player);
  onTestFinished(() => second.rcon.close());
  const seen = watch(second.bot);
  await second.rcon.command(`${inside} run difficulty normal`);
  await leave(second.rcon, second.bot, nearby);
  await second.bot.waitForTicks(60);
  // Nothing of the old fight is left behind.
  for (const kind of ["zombie", "bogged"])
    expect(
      await second.rcon.command(
        `${inside} positioned ${hollow.floor.x.toString()} ${hollow.floor.y.toString()} ${hollow.floor.z.toString()} if entity @e[type=${kind},distance=..30]`,
      ),
    ).toContain("Test failed");
  await goTo(second.rcon, second.bot, hollow.floor);
  await fight(
    second.rcon,
    second.bot,
    () => seen.chat.some((text) => text.includes("The vault is open")),
    { centre: hollow.floor, radius: 24, limitMs: 240_000 },
  );
  expect(seen.titles.some((title) => title.includes("Rootlings"))).toBe(true);
  const prize = await takePrize(
    second.rcon,
    second.bot,
    hollow.vaultFront,
    hollow.vault,
  );
  process.stdout.write(`${prize}\n`);
  await second.rcon.command("save-all flush");

  // The win and the payment are both remembered.
  const third = await restart(server, second.rcon, player);
  onTestFinished(async () => {
    third.rcon.close();
    await disconnectBot(third.bot);
  });
  await goTo(third.rcon, third.bot, hollow.vaultFront);
  await refusesMore(third.bot, hollow.vault);
}, 900_000);
