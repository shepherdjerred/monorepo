import type { Bot } from "mineflayer";
import { describe, expect } from "vitest";
import { z } from "zod";
import { test } from "./fixtures.ts";
import { waitUntil } from "./harness/bot.ts";
import { setRwfDenied } from "./harness/fake-brain.ts";
import { status, transcript, waitForLobby } from "./harness/rwf-match.ts";

async function openGames(bot: Bot): Promise<void> {
  bot.chat("/games");
  await waitUntil(
    "Search and Destroy in the games menu",
    () => bot.currentWindow?.slots[0]?.name === "iron_sword",
  );
  expect(bot.currentWindow?.inventoryStart).toBe(54);
}

describe("Games menu", () => {
  test("discovers an empty Search and Destroy lobby and respects its join rollout", async ({
    bot,
    rcon,
    brain,
  }) => {
    await waitForLobby(rcon);
    const log = transcript(bot);
    await setRwfDenied(brain.port, [z.uuid().parse(bot.player.uuid)]);
    try {
      await openGames(bot);
      await bot.clickWindow(0, 0, 0);
      await log.until(/Search and Destroy is not open to you yet\./u);
      const denied = await status(rcon);
      expect(denied.humans).toBe(0);
    } finally {
      await setRwfDenied(brain.port, []);
    }
    await openGames(bot);
    await bot.clickWindow(0, 0, 0);
    await log.until(new RegExp(`${bot.username} joined the match`, "u"));
    const joined = await status(rcon);
    expect(joined.humans).toBe(1);
    bot.chat("/rwf leave");
    await waitForLobby(rcon);
  });
});
