import { DiscordChannelIdSchema } from "@scout-for-lol/data";
import { describe, expect, test } from "vitest";
import { channelAddLines } from "#src/lib/server/manage.ts";
import { addToChannel } from "./add-to-channel.ts";

const channelId = DiscordChannelIdSchema.parse("100000000000000001");
const base = { channelId, alias: "Sable" };
const added = () => Promise.resolve({ kind: "added" });
const refused = () => Promise.reject(new Error("Scout can’t post there"));

async function line(result: ReturnType<typeof addToChannel>) {
  return channelAddLines(
    [await result],
    [{ id: channelId, name: "ranked-only" }],
  )[0];
}

describe("adding a player to one more channel", () => {
  test("says nothing was added when the add fails", async () => {
    const result = await line(
      addToChannel(base, { add: refused, setGames: added }),
    );
    expect(result?.text).toBe(
      "#ranked-only: Sable not added (Scout can’t post there)",
    );
  });

  test("says every game posts when only the games fail", async () => {
    const result = await line(
      addToChannel(base, { add: added, setGames: refused }),
    );
    expect(result).toMatchObject({
      failed: true,
      text: "#ranked-only: added Sable, but every game will be posted (Scout can’t post there)",
    });
  });
});
