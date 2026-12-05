import { describe, expect } from "vitest";
import { test } from "./fixtures.ts";
import {
  connectBot,
  disconnectBot,
  waitForMessage,
  waitUntil,
} from "./harness/bot.ts";
import { brainControlUrl } from "./harness/fake-brain.ts";
import type { RconClient } from "#e2e/harness/rcon.ts";

async function untilStatus(
  rcon: RconClient,
  predicate: (status: string) => boolean,
  timeout = 15_000,
) {
  const deadline = Date.now() + timeout;
  let status: string;
  do {
    status = await rcon.command("companiontest status");
    if (predicate(status)) return status;
    await Bun.sleep(250);
  } while (Date.now() < deadline);
  throw new Error(`Companion status never matched: ${status}`);
}

function identities(status: string) {
  return [...status.matchAll(/(rowan|juniper|flint) uuid=([a-f0-9-]+)/gu)]
    .map((match) => {
      if (match[1] === undefined || match[2] === undefined)
        throw new Error("Incomplete companion identity");
      return `${match[1]}:${match[2]}`;
    })
    .toSorted();
}

describe("Citizens survival companions on Paper", () => {
  test("Beginner's Luck protects both the human and a roaming companion", async ({
    bot,
    brain,
    rcon,
    server,
    secondBot,
  }) => {
    const control = brainControlUrl(brain.port, "/v1/__control/beginners");
    const setBeginners = async (ids: string[]) => {
      const response = await fetch(control, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(ids),
      });
      expect(response.ok).toBe(true);
    };
    await setBeginners([bot.player.uuid]);
    try {
      await disconnectBot(bot);
      const human = await connectBot({
        host: server.host,
        port: server.gamePort,
        username: bot.username,
      });
      try {
        const ready = waitForMessage(
          human,
          /You take 10% of ordinary mob damage/u,
        );
        human.chat("/beginnersluck");
        await ready;
        await untilStatus(rcon, (status) => status.includes("rowan uuid="));
        await rcon.command(`companiontest visit ${human.username}`);
        const command = (text: string) =>
          rcon.command(`execute at ${human.username} run ${text}`);
        await command(`minecraft:tp ${secondBot.username} ~4 ~ ~`);
        const veteranReady = waitForMessage(
          secondBot,
          /Beginner's luck is off/u,
        );
        secondBot.chat("/beginnersluck");
        await veteranReady;
        // Citizens respawns bodies during the visit. Let vanilla's spawn protection expire.
        await human.waitForTicks(65);
        const rowan = '@e[name="Rowan [NPC]",limit=1]';
        const health = (target: string) =>
          command(`data get entity ${target} Health`);
        const npcBefore = await health(rowan);
        const humanBefore = await health(human.username);
        expect(npcBefore).toMatch(/entity data: [\d.]+f/u);
        expect(humanBefore).toMatch(/entity data: [\d.]+f/u);
        await command(
          `damage ${rowan} 100 minecraft:arrow by ${human.username}`,
        );
        await command(
          `damage ${human.username} 4 minecraft:player_attack by ${rowan}`,
        );
        expect(await health(rowan)).toBe(npcBefore);
        expect(await health(human.username)).toBe(humanBefore);
        const controlHit = await command(
          `damage ${rowan} 1 minecraft:player_attack by ${secondBot.username}`,
        );
        expect(await health(rowan), controlHit).not.toBe(npcBefore);
      } finally {
        await disconnectBot(human);
      }
    } finally {
      await setBeginners([]);
    }
  });

  test("native crafting and placement consume items and honor cancellation and claims", async ({
    bot,
    rcon,
  }) => {
    await rcon.command(`companiontest visit ${bot.username}`);
    const audit = await rcon.command("companiontest audit");
    expect(audit).toContain(
      "audit block=OAK_LOG natural=true unqueued=true loaded=true",
    );
    const result = await rcon.command("companiontest native");
    expect(result).toContain(
      "native cancelled=false retained=2 crafted=true logs=1 planks=4 deniedMining=false mined=true placed=true remaining=3",
    );
    expect(result).toContain("food=15 bread=1");
  });

  test("three player bodies mine native resources and conserve inventories across suspension", async ({
    bot,
    rcon,
  }) => {
    await rcon.command(`companiontest visit ${bot.username}`);
    const initial = await untilStatus(
      rcon,
      (status) => (status.match(/uuid=/gu)?.length ?? 0) === 3,
    );
    expect(initial).toContain("BREAD:8");
    // The first command can race the async Citizens hydration after bot join.
    // Revisit only after all three persistent player bodies have spawned.
    await rcon.command(`companiontest visit ${bot.username}`);
    expect(await rcon.command("companiontest scan")).toContain(
      "candidate=Optional[",
    );
    await waitUntil(
      "three visible companion player bodies",
      () =>
        Object.values(bot.entities).filter(
          (entity) =>
            entity.type === "player" && entity.username?.includes("[NPC]"),
        ).length === 3,
    );
    await rcon.command("companiontest spread");
    const mined = await untilStatus(
      rcon,
      (status) => /OAK_LOG:\d+/u.test(status),
      90_000,
    );
    const originalIdentities = identities(mined);
    expect(originalIdentities).toHaveLength(3);
    await rcon.command("companiontest off");
    await untilStatus(rcon, (status) => !status.includes("uuid="));
    await rcon.command("companiontest on");
    const restored = await untilStatus(
      rcon,
      (status) => (status.match(/uuid=/gu)?.length ?? 0) === 3,
    );
    expect(identities(restored)).toEqual(originalIdentities);
    expect(restored).toMatch(/OAK_LOG:\d+/u);
  }, 120_000);

  test("native death preserves identity and does not replace the starter inventory", async ({
    bot,
    rcon,
  }) => {
    await rcon.command(`companiontest visit ${bot.username}`);
    const before = await untilStatus(rcon, (status) =>
      status.includes("rowan uuid="),
    );
    const identity = /rowan uuid=([a-f0-9-]+)/u.exec(before)?.[1];
    if (identity === undefined)
      throw new Error("Missing Rowan identity before death");
    await rcon.command("companiontest kill rowan");
    const respawned = await untilStatus(rcon, (status) => {
      const rowan = status
        .split("\n")
        .find((line) => line.includes("rowan uuid="));
      return rowan !== undefined && !rowan.includes("BREAD:");
    });
    expect(respawned).toContain(`rowan uuid=${identity}`);
    const rowan = respawned
      .split("\n")
      .find((line) => line.includes("rowan uuid="));
    expect(rowan).not.toContain("WOODEN_PICKAXE:");
  });
});
