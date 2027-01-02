import { describe, expect } from "vitest";
import { test } from "#e2e/fixtures.ts";
import {
  connectBot,
  disconnectBot,
  waitForMessage,
  waitUntil,
} from "#e2e/harness/bot.ts";

test("a bound focus stays with its player through a drop and death", async ({
  bot,
  rcon,
}) => {
  const player = bot.username;
  await rcon.command("forceload add 2400 1700");
  await rcon.command("fill 2398 100 1699 2402 100 1704 minecraft:stone");
  await rcon.command("fill 2398 101 1699 2402 104 1704 minecraft:air");
  await rcon.command(`minecraft:tp ${player} 2400.5 101 1700.5`);
  await rcon.command(`clear ${player} minecraft:paper`);
  await rcon.command(
    `lp user ${player} permission set thestorm.track.spellcaster.1 true`,
  );
  const bound = waitForMessage(bot, /Your haste focus is ready/u);
  bot.chat("/spells bind haste");
  await bound;
  await waitUntil("bound focus arrives", () =>
    bot.inventory.items().some((item) => item.name === "paper"),
  );
  const focus = bot.inventory.items().find((item) => item.name === "paper");
  if (focus === undefined) throw new Error("Bound focus is missing");
  await bot.equip(focus, "hand");
  const focusSlot = bot.quickBarSlot;
  await bot.clickWindow(36 + focusSlot, 1, 4);
  await bot.waitForTicks(4);
  expect(
    await rcon.command(
      `execute if items entity ${player} weapon.mainhand minecraft:paper`,
    ),
  ).toContain("Test passed");

  let died = false;
  bot.once("death", () => {
    died = true;
  });
  await rcon.command(`kill ${player}`);
  await waitUntil(
    "respawned with exactly one focus",
    () =>
      died &&
      bot.health > 0 &&
      bot.inventory.items().filter((item) => item.name === "paper").length ===
        1,
  );
  expect(await rcon.command(`clear ${player} minecraft:paper 0`)).toContain(
    "Found 1 matching item",
  );
  await rcon.command("forceload remove 2400 1700");
});

describe("spellbook discovery on Paper", () => {
  test("a book teaches permanently, consumes once, and preserves duplicates", async ({
    bot,
    rcon,
    server,
  }) => {
    await rcon.command(`clear ${bot.username} minecraft:paper`);
    const before = await rcon.command("time query gametime");
    const start = Number(/(\d+) tick/u.exec(before)?.[1]);
    if (!Number.isFinite(start)) throw new TypeError(`No game time: ${before}`);
    await rcon.command(`spells book blink ${bot.username} 2`);
    await waitUntil("discovery book arrives", () =>
      bot.inventory
        .items()
        .some((item) => item.name === "paper" && item.count === 2),
    );
    // Wait for Paper's held-slot resend before beginning the use animation.
    await waitUntil("server resends the held slot", async () => {
      const reply = await rcon.command("time query gametime");
      return Number(/(\d+) tick/u.exec(reply)?.[1]) >= start + 2;
    });
    const book = bot.inventory.items().find((item) => item.name === "paper");
    if (book === undefined) throw new Error("Discovery book disappeared");
    await bot.equip(book, "hand");
    const learned = waitForMessage(bot, /You learned blink/u);
    bot.activateItem();
    await learned;
    bot.deactivateItem();
    // Leave immediately after confirmation to exercise saving the learned state
    // and the consumed book together.
    await disconnectBot(bot);
    const returning = await connectBot({
      host: server.host,
      port: server.gamePort,
      username: bot.username,
    });
    try {
      await waitUntil("duplicate book survives reconnect", () =>
        returning.inventory
          .items()
          .some((item) => item.name === "paper" && item.count === 1),
      );
      const retained = returning.inventory
        .items()
        .find((item) => item.name === "paper");
      if (retained === undefined) throw new Error("Retained book disappeared");
      await returning.equip(retained, "hand");
      const remembered = waitForMessage(returning, /already know this spell/u);
      returning.activateItem();
      await remembered;
      returning.deactivateItem();
      expect(
        returning.inventory.items().find((item) => item.name === "paper")
          ?.count,
      ).toBe(1);

      let died = false;
      returning.once("death", () => {
        died = true;
      });
      await rcon.command(`minecraft:tp ${returning.username} 4000.5 65 0.5`);
      await rcon.command(`kill ${returning.username}`);
      await waitUntil("player death observed", () => died);
      await waitUntil("player respawned", () => returning.health > 0);
      await rcon.command(`clear ${returning.username} minecraft:paper`);
      await waitUntil("old book removed", () =>
        returning.inventory.items().every((item) => item.name !== "paper"),
      );
      const beforeSecondBook = await rcon.command("time query gametime");
      const secondBookStart = Number(/(\d+) tick/u.exec(beforeSecondBook)?.[1]);
      if (!Number.isFinite(secondBookStart))
        throw new TypeError(`No game time: ${beforeSecondBook}`);
      await rcon.command(`spells book blink ${returning.username}`);
      await waitUntil("new book arrives after respawn", () =>
        returning.inventory.items().some((item) => item.name === "paper"),
      );
      await waitUntil("server resends the second book slot", async () => {
        const reply = await rcon.command("time query gametime");
        return Number(/(\d+) tick/u.exec(reply)?.[1]) >= secondBookStart + 2;
      });
      const afterDeath = returning.inventory
        .items()
        .find((item) => item.name === "paper");
      if (afterDeath === undefined) throw new Error("Respawn book disappeared");
      await returning.equip(afterDeath, "hand");
      const rememberedAfterDeath = waitForMessage(
        returning,
        /already know this spell/u,
      );
      returning.activateItem();
      await rememberedAfterDeath;
      returning.deactivateItem();
      expect(
        returning.inventory.items().find((item) => item.name === "paper")
          ?.count,
      ).toBe(1);
    } finally {
      await disconnectBot(returning);
    }
    const finalVisit = await connectBot({
      host: server.host,
      port: server.gamePort,
      username: bot.username,
    });
    try {
      await waitUntil("book survives final reconnect", () =>
        finalVisit.inventory
          .items()
          .some((item) => item.name === "paper" && item.count === 1),
      );
      const finalBook = finalVisit.inventory
        .items()
        .find((item) => item.name === "paper");
      if (finalBook === undefined) throw new Error("Final book disappeared");
      await finalVisit.equip(finalBook, "hand");
      const rememberedFinally = waitForMessage(
        finalVisit,
        /already know this spell/u,
      );
      finalVisit.activateItem();
      await rememberedFinally;
      finalVisit.deactivateItem();
      expect(
        finalVisit.inventory.items().find((item) => item.name === "paper")
          ?.count,
      ).toBe(1);
    } finally {
      await disconnectBot(finalVisit);
    }
  });
});
