import { describe } from "vitest";
import { test } from "./fixtures.ts";
import { waitForMessage } from "./harness/bot.ts";

describe("settings", () => {
  test("/settings and /tptoggle change the same saved preference", async ({
    bot,
  }) => {
    bot.chat("/settings essentials.teleport_requests off");
    await waitForMessage(bot, /\[Settings\]: Teleport requests is now Off\./u);

    bot.chat("/tptoggle");
    await waitForMessage(
      bot,
      /Players can send you teleport requests again\./u,
    );

    bot.chat("/settings essentials.teleport_requests");
    await waitForMessage(bot, /\[Settings\]: Teleport requests: On\./u);
  });

  test("/settings hides a channel the way /channels does", async ({ bot }) => {
    bot.chat("/settings chat.channel.war off");
    await waitForMessage(bot, /\[Settings\]: War chat is now Off\./u);

    bot.chat("/channels show war");
    await waitForMessage(bot, /War chat is shown again\./u);

    bot.chat("/settings reset chat.focus");
    await waitForMessage(bot, /\[Settings\]: Talking in is back to Global\./u);
  });
});
