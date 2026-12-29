import type { Bot } from "mineflayer";
import { expect } from "vitest";
import { test } from "#e2e/fixtures.ts";
import { waitForMessage, waitUntil } from "#e2e/harness/bot.ts";

/** Choose the named item in the server menu, never in the player's inventory. */
async function choose(bot: Bot, item: string, label: string): Promise<void> {
  let slot = -1;
  await waitUntil(`menu contains ${label}`, () => {
    const window = bot.currentWindow;
    if (window === null) return false;
    slot = window.slots
      .slice(10, 17)
      .findIndex(
        (entry) =>
          entry?.name === item && JSON.stringify(entry).includes(label),
      );
    return slot !== -1;
  });
  await bot.clickWindow(slot + 10, 0, 0);
}

test("friends review both sides through the Java inventory and typed confirmation", async ({
  bot,
  secondBot,
  rcon,
}) => {
  bot.chat("/menu inventory");
  await choose(bot, "player_head", "Friends");
  await choose(bot, "player_head", secondBot.username);
  await choose(bot, "red_dye", "Not now");
  const empty = waitForMessage(secondBot, /no friend requests waiting/u);
  secondBot.chat("/friends requests");
  await empty;

  bot.chat("/menu");
  await choose(bot, "player_head", "Friends");
  await choose(bot, "player_head", secondBot.username);
  await choose(bot, "book", "Review all");
  const invitation = waitForMessage(secondBot, /wants to be friends/u);
  await choose(bot, "lime_dye", "Send request");
  await invitation;

  const review = waitForMessage(secondBot, /\/friend confirm ([a-z0-9]+)/u);
  secondBot.chat(`/friends add ${bot.username}`);
  const [, code] = await review;
  if (code === undefined) throw new Error("Missing friend confirmation code");
  const pending = waitForMessage(bot, /no friends yet/u);
  bot.chat("/friend list");
  await pending;
  const receipt = waitForMessage(bot, /accepted your friend request/u);
  secondBot.chat(`/friend confirm ${code}`);
  await receipt;
  const expired = waitForMessage(secondBot, /review expired or changed/u);
  secondBot.chat(`/friend confirm ${code}`);
  await expired;

  await rcon.command(`op ${secondBot.username}`);
  secondBot.chat("/menu inventory");
  await choose(secondBot, "player_head", "Friends");
  const scope = `friend ${bot.username} ${secondBot.username} pair`;
  const inspect = waitForMessage(secondBot, /Before ·/u);
  secondBot.chat(`/accessadmin inspect ${scope}`);
  await inspect;
  const confirm = waitForMessage(
    secondBot,
    /\/accessadmin confirm ([a-f0-9-]+)/u,
  );
  secondBot.chat(`/accessadmin revoke ${scope} case 428`);
  const [, id] = await confirm;
  if (id === undefined) throw new Error("Missing staff review ID");
  const notified = waitForMessage(bot, /Staff changed friend access/u);
  const saved = waitForMessage(secondBot, /Saved\. Receipt/u);
  await Promise.all([
    saved,
    notified,
    choose(secondBot, "lime_dye", "Confirm once"),
  ]);
  const replay = waitForMessage(secondBot, /review is unavailable/u);
  secondBot.chat(`/accessadmin confirm ${id}`);
  await replay;
  const history = waitForMessage(secondBot, /revoke · case 428/u);
  secondBot.chat(`/accessadmin history friend ${bot.username} 428`);
  await history;
  const detail = waitForMessage(bot, /Staff changed friend access/u);
  bot.chat("/recap list");
  await detail;
});

test("a camp owner can review a timed visitor and inspect the saved invitation", async ({
  bot,
  secondBot,
}) => {
  const created = waitForMessage(bot, /Created your camp/u, 30_000);
  bot.chat("/camp create");
  await created;
  bot.chat("/menu inventory");
  await choose(bot, "oak_door", "Towns");
  await choose(bot, "player_head", "People and invitations");
  await choose(bot, "feather", "Invite a visitor");
  await choose(bot, "player_head", secondBot.username);
  await choose(bot, "clock", "2h");
  const empty = waitForMessage(bot, /No active invitations/u);
  bot.chat("/town access");
  await empty;
  await Promise.all([
    waitForMessage(bot, /Invitation change saved/u),
    choose(bot, "lime_dye", "Confirm once"),
  ]);
  const listed = waitForMessage(bot, /^.*Visitor · invited by.*$/u);
  bot.chat("/town access");
  const [line] = await listed;
  expect(line).toContain(secondBot.username);
  expect(line).toContain(bot.username);
  expect(line).toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/u);
});
