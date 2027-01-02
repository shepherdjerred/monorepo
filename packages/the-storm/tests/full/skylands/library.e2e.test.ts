import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { expect } from "vitest";
import { test } from "#e2e/fixtures.ts";
import { waitForMessage, waitUntil } from "#e2e/harness/bot.ts";
import {
  arm,
  click,
  fight,
  goTo,
  inside,
  leave,
  library,
  protect,
  takePrize,
  watch,
} from "#e2e/harness/skylands/landmarks.ts";
import {
  answerRiddle,
  listen,
  repeatEcho,
} from "#e2e/harness/skylands/library.ts";

/** Its guards are bigger than ordinary zombies and live under the ground. */
function guards(bot: Bot) {
  return Object.values(bot.entities).filter(
    (entity) =>
      ["zombie", "stray"].includes(entity.name ?? "") &&
      /Book Warden|Scribe|Loose Page/u.test(JSON.stringify(entity.metadata)),
  );
}

test("the Sunken Library can be solved, keeps its guardians, and pays", async ({
  rcon,
  bot,
}) => {
  const seen = watch(bot);
  const heard = listen(bot);
  const times = (title: string) =>
    seen.titles.filter((text) => text.includes(title)).length;
  const below = library.echo.y + 7;
  await rcon.command(`${inside} run difficulty normal`);
  await rcon.command(`gamemode survival ${bot.username}`);
  await arm(rcon, bot);
  await protect(rcon, bot);
  await goTo(rcon, bot, library.start);
  await waitUntil(
    "the library begins",
    () => times("The Sunken Library") > 0,
    20_000,
  );

  // A wrong answer wakes the guardians.
  await answerRiddle(rcon, bot, false);
  await waitUntil("the guardians wake", () => guards(bot).length >= 4, 20_000);

  // They follow the player toward the door, but they do not get out.
  await goTo(rcon, bot, library.start);
  for (let look = 0; look < 40; look += 1) {
    await bot.waitForTicks(5);
    for (const guard of guards(bot))
      expect(guard.position.y).toBeLessThan(below);
  }
  const { x, y, z } = library.door;
  for (const out of [
    `${x.toString()} ${y.toString()} ${z.toString()}`,
    `${(x - 60).toString()} ${(y + 20).toString()} ${z.toString()}`,
  ]) {
    await rcon.command(
      `${inside} positioned ${library.riddle.x.toString()} ${library.riddle.y.toString()} ${library.riddle.z.toString()} run minecraft:tp @e[type=zombie,distance=..40,limit=1] ${out}`,
    );
    await bot.waitForTicks(30);
    for (const guard of guards(bot))
      expect(guard.position.y).toBeLessThan(below);
    expect(
      await rcon.command(
        `${inside} positioned ${out} if entity @e[type=zombie,distance=..3]`,
      ),
    ).toContain("Test failed");
  }
  expect(guards(bot).length).toBeGreaterThanOrEqual(4);

  // Nothing can be answered before they are beaten.
  await fight(rcon, bot, () => guards(bot).length === 0, {
    centre: library.riddle,
    radius: 40,
    limitMs: 90_000,
  });
  await answerRiddle(rcon, bot, true);
  await waitUntil("the riddle is solved", () => times("Solved") === 1, 20_000);

  // Everybody leaves, so both rooms have to be solved again.
  const over = waitForMessage(bot, /The challenge starts over/u, 90_000);
  await leave(rcon, bot, new Vec3(2107, 290, 100));
  await over;
  const begun = times("The Sunken Library");
  await goTo(rcon, bot, library.start);
  await waitUntil(
    "the library begins again",
    () => times("The Sunken Library") > begun,
    20_000,
  );
  await answerRiddle(rcon, bot, true);
  await waitUntil(
    "the riddle is solved again",
    () => times("Solved") === 2,
    20_000,
  );
  expect(times("The Last Reading Hall")).toBe(0);
  await goTo(rcon, bot, library.vaultFront);
  const shut = waitForMessage(bot, /sealed until its guardian/u, 10_000);
  await click(bot, library.vault);
  await shut;
  await repeatEcho(rcon, bot, heard, () => times("Solved") === 3);

  await waitUntil(
    "the last hall wakes",
    () => times("The Last Reading Hall") > 0,
    20_000,
  );
  await goTo(rcon, bot, library.hall);
  await fight(
    rcon,
    bot,
    () => seen.chat.some((text) => text.includes("The vault is open")),
    { centre: library.hall, radius: 34, limitMs: 240_000 },
  );
  const prize = await takePrize(rcon, bot, library.vaultFront, library.vault);
  expect(prize).toMatch(/Spell|Book|Tome/iu);
  process.stdout.write(`${prize}\n`);
}, 600_000);
