import { describe, expect } from "vitest";
import { test } from "#e2e/fixtures.ts";
import { waitForMessage } from "#e2e/harness/bot.ts";

// The full profile loads both the advancements and titles modules.
describe("achievements and titles", () => {
  test("founding a camp awards its advancement and unlocks its title", async ({
    bot,
  }) => {
    const created = waitForMessage(bot, /Created your camp/u, 30_000);
    const advancement = waitForMessage(
      bot,
      /has made the advancement \[Settler\]/u,
      30_000,
    );
    const unlocked = waitForMessage(bot, /Unlocked title Campfounder/u, 30_000);
    bot.chat("/camp create");
    await Promise.all([created, advancement, unlocked]);
    const equipped = waitForMessage(
      bot,
      /Equipped title .*Campfounder/u,
      30_000,
    );
    bot.chat("/title set campfounder");
    const message = await equipped;
    expect(message[0]).toMatch(/Campfounder/u);
  });
});
