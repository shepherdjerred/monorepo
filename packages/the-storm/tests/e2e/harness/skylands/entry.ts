/** Lets test players into Skylands, which admits nobody by itself. */
import type { Bot } from "mineflayer";
import { expect } from "vitest";
import { waitUntil } from "#e2e/harness/bot.ts";
import type { SkylandsAccess } from "#e2e/harness/brain/skylands-access.ts";
import { brainControlUrl } from "#e2e/harness/fake-brain.ts";
import type { RconClient } from "#e2e/harness/rcon.ts";

/** The server reads the list, and sends players out, every ten seconds. */
export const accessRefresh = 30_000;

export async function setAccess(
  port: number,
  access: SkylandsAccess | null,
): Promise<void> {
  const response = await fetch(
    brainControlUrl(port, "/v1/__control/skylands"),
    {
      method: "POST",
      body: JSON.stringify({ access }),
    },
  );
  expect(response.ok).toBe(true);
}

/** Lists these players and nobody else. */
export function admit(port: number, ...bots: Bot[]): Promise<void> {
  return setAccess(port, {
    open: false,
    players: bots.map((bot) => bot.username),
  });
}

export async function inSkylands(
  rcon: RconClient,
  name: string,
): Promise<boolean> {
  const reply = await rcon.command(`data get entity ${name} Dimension`);
  return reply.includes("minecraft:skylands");
}

/** An operator teleport into open sky, which asks no travel feature first. */
export function send(rcon: RconClient, name: string): Promise<string> {
  return rcon.command(
    `execute in minecraft:skylands run minecraft:tp ${name} 1000.5 251 1000.5`,
  );
}

/** Sends the player in again and again, until the server has read that they may enter. */
export async function arrives(rcon: RconClient, name: string): Promise<void> {
  await waitUntil(
    `${name} is let into Skylands`,
    async () => {
      if (await inSkylands(rcon, name)) return true;
      await send(rcon, name);
      return false;
    },
    accessRefresh,
  );
}
