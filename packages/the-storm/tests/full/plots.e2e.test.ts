import { randomUUID } from "node:crypto";
import { describe, expect } from "vitest";
import { Vec3 } from "vec3";
import { z } from "zod";
import type { RconClient } from "#e2e/harness/rcon.ts";
import type { Bot } from "mineflayer";
import { test } from "#e2e/fixtures.ts";
import { waitForMessage, waitUntil } from "#e2e/harness/bot.ts";

async function reconcile(rcon: RconClient): Promise<void> {
  const operation = randomUUID();
  expect(await rcon.command(`plot admin reconcile ${operation}`)).toContain(
    operation,
  );
  for (let attempt = 0; attempt < 100; attempt++) {
    const response = await rcon.command(`plot admin status ${operation}`);
    if (response.includes("FAILED")) throw new Error(response);
    if (response.includes("COMPLETE")) return;
    await Bun.sleep(100);
  }
  throw new Error(`Recovery ${operation} never completed`);
}

async function recoverMaterials(
  bot: Bot,
  rcon: RconClient,
  previousId: string,
): Promise<void> {
  await rcon.command("setblock 65 69 -183 chest");
  await rcon.command(
    'data merge block 65 69 -183 {Items:[{Slot:0b,id:"minecraft:diamond",count:3,components:{"minecraft:custom_name":"Recovery diamond"}}]}',
  );
  await rcon.command("setblock 66 69 -183 oak_planks");
  await rcon.command("setblock 65 69 -182 oak_wall_sign[facing=south]");
  const ready = waitForMessage(bot, /PLOT_FIXTURE READY/u);
  await rcon.command(`plotfixture materials ${bot.username}`);
  await ready;
  await reconcile(rcon);
  const listing = waitForMessage(
    bot,
    /Recovered shop: market-01.*[\da-f-]{36}/u,
  );
  bot.chat("/mail");
  const [message] = await listing;
  const id = /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/u.exec(message)?.[0];
  if (id === undefined || id === previousId)
    throw new Error(`New recovery missing: ${message}`);
  bot.chat(`/mail claim ${id} materials`);
  await waitUntil("native stock metadata delivered", () =>
    bot.inventory
      .items()
      .some(
        (item) =>
          item.name === "diamond" &&
          item.count === 3 &&
          JSON.stringify(item).includes("Recovery diamond"),
      ),
  );
  await waitUntil("wall sign returned as a sign item", () =>
    bot.inventory.items().some((item) => item.name === "oak_sign"),
  );
  expect(bot.inventory.items().some((item) => item.name === "oak_planks")).toBe(
    true,
  );
  expect(
    bot.inventory
      .items()
      .some(
        (item) =>
          item.name === "chest" &&
          !JSON.stringify(item).includes("Packed shop:"),
      ),
  ).toBe(true);
  const exclusive = waitForMessage(bot, /You already chose materials/u);
  bot.chat(`/mail claim ${id} packed`);
  await exclusive;
}

async function checkShopDoors(owner: Bot, visitor: Bot, rcon: RconClient) {
  const street = new Vec3(65, 69, -186);
  const shop = new Vec3(65, 69, -184);
  for (const door of [street, shop]) {
    for (const [height, half] of [
      [69, "lower"],
      [70, "upper"],
    ] as const) {
      await rcon.command(
        `setblock 65 ${height.toString()} ${door.z.toString()} minecraft:oak_door[half=${half}] strict`,
      );
    }
  }
  async function click(player: Bot, door: Vec3) {
    await rcon.command(`minecraft:tp ${player.username} 66.5 69 -184.5`);
    await waitUntil(
      "player reaches the shop doors",
      () =>
        player.entity.position.distanceTo(new Vec3(66.5, 69, -184.5)) < 0.5 &&
        player.blockAt(door)?.name === "oak_door",
    );
    const target = player.blockAt(door);
    if (target == null) throw new Error("Shop door is missing");
    await player.activateBlock(target);
  }
  async function hasState(door: Vec3, open: boolean) {
    const response = await rcon.command(
      `execute if block 65 69 ${door.z.toString()} minecraft:oak_door[open=${String(open)}]`,
    );
    return response.includes("Test passed");
  }
  await click(visitor, street);
  await waitUntil("visitor opens the street door", () =>
    hasState(street, true),
  );
  const denied = waitForMessage(visitor, /is protected; you can't/u);
  await click(visitor, shop);
  await denied;
  expect(await hasState(shop, false)).toBe(true);
  await rcon.command(`minecraft:tp ${visitor.username} 71.5 69 -185.5`);
  await click(owner, shop);
  await waitUntil("leaseholder opens the shop door", () =>
    hasState(shop, true),
  );
  await rcon.command("fill 65 69 -186 65 70 -184 air replace oak_door");
}

async function tradeAtRestoredShop(customer: Bot, rcon: RconClient) {
  await rcon.command(`minecraft:tp ${customer.username} 301.5 120 304.5`);
  await waitUntil(
    "customer sees recovered shop",
    () =>
      customer.entity.position.distanceTo(new Vec3(301.5, 120, 304.5)) < 0.3 &&
      customer.blockAt(new Vec3(301, 120, 302))?.name === "oak_wall_sign",
  );
  const sign = customer.blockAt(new Vec3(301, 120, 302));
  if (sign === null) throw new Error("Restored shop sign missing");
  const receipt = waitForMessage(customer, /\[Shop\].*/u);
  await customer.activateBlock(sign, new Vec3(0, 0, 1));
  const [trade] = await receipt;
  expect(trade).toContain("You bought 2 Diamond");
  await waitUntil("recovered shop trades its original stock", () =>
    customer.inventory
      .items()
      .some((item) => item.name === "diamond" && item.count === 2),
  );
}

describe("protected shop recovery", () => {
  test("archives stock and decoration, resets the rental and unpacks one owner-bound shop", async ({
    bot,
    secondBot,
    rcon,
  }) => {
    await rcon.command("forceload add 64 -184 75 -173");
    await rcon.command("fill 64 68 -186 75 68 -173 stone");
    await rcon.command("fill 64 69 -184 75 96 -173 air");
    await rcon.command(`op ${bot.username}`);
    const baseline = waitForMessage(bot, /Recovery baseline saved/u);
    bot.chat("/plot admin baseline market-01");
    await baseline;
    await rcon.command(`deop ${bot.username}`);
    const active = waitForMessage(bot, /PLOT_FIXTURE READY/u);
    await rcon.command(`plotfixture active ${bot.username}`);
    await active;
    await checkShopDoors(bot, secondBot, rcon);
    await rcon.command("setblock 65 69 -183 chest");
    await rcon.command(
      'data merge block 65 69 -183 {Items:[{Slot:0b,id:"minecraft:diamond",count:7}]}',
    );
    await rcon.command("setblock 66 69 -183 oak_planks");
    await rcon.command("setblock 66 69 -184 barrel");
    await rcon.command(
      `lp user ${bot.username} permission set thestorm.towns.bypass true`,
    );
    await rcon.command(
      `lp user ${bot.username} permission set thestorm.track.shopkeeper.1 true`,
    );
    await rcon.command(`minecraft:tp ${bot.username} 65.5 69 -181.5`);
    await waitUntil(
      "owner arrives beside the source chest",
      () =>
        bot.entity.position.distanceTo(new Vec3(65.5, 69, -181.5)) < 0.3 &&
        bot.blockAt(new Vec3(65, 69, -183))?.name === "chest",
    );
    await bot.waitForChunksToLoad();
    await bot.lookAt(new Vec3(65.5, 69.5, -182.5), true);
    await bot.waitForTicks(2);
    // Mineflayer's cursor helper uses body height; lookAt and native Paper use eye height.
    const eyeHeight = z
      .object({ eyeHeight: z.number().positive() })
      .parse(bot.entity).eyeHeight;
    const { yaw, pitch } = bot.entity;
    const ray = bot.world.raycast(
      bot.entity.position.offset(0, eyeHeight, 0),
      new Vec3(
        -Math.sin(yaw) * Math.cos(pitch),
        Math.sin(pitch),
        -Math.cos(yaw) * Math.cos(pitch),
      ),
      5,
    );
    const target = z
      .object({
        name: z.string(),
        position: z.object({ x: z.number(), y: z.number(), z: z.number() }),
      })
      .nullable()
      .parse(ray);
    expect(
      target?.name,
      JSON.stringify({
        feet: bot.entity.position,
        height: bot.entity.height,
        yaw: bot.entity.yaw,
        pitch: bot.entity.pitch,
        target: target?.position,
        nativePosition: await rcon.command(
          `data get entity ${bot.username} Pos`,
        ),
        nativeRotation: await rcon.command(
          `data get entity ${bot.username} Rotation`,
        ),
      }),
    ).toBe("chest");
    const locked = waitForMessage(
      bot,
      /Locked as private\. Your town or camp mates can open it but not break it; \/lock share off keeps it to you\. Grant more access with \/lock trust\./u,
    );
    bot.chat("/lock");
    await locked;
    await rcon.command(
      `lp user ${bot.username} permission unset thestorm.towns.bypass`,
    );
    await rcon.command(`minecraft:tp ${bot.username} 65.5 69 -185.5`);
    await waitUntil(
      "owner leaves the shop volume",
      () => bot.entity.position.distanceTo(new Vec3(65.5, 69, -185.5)) < 0.3,
    );
    await rcon.command(
      'summon armor_stand 67.5 69 -182.5 {NoGravity:1b,CustomName:"Recovery decoration"}',
    );
    const ready = waitForMessage(bot, /PLOT_FIXTURE READY/u);
    await rcon.command(`plotfixture ${bot.username}`);
    await ready;
    await rcon.command(
      `lp user ${bot.username} permission set thestorm.towns.bypass true`,
    );
    await bot.lookAt(new Vec3(66.5, 69.5, -183.5), true);
    await bot.waitForTicks(2);
    expect(bot.blockAtCursor(5)?.name).toBe("barrel");
    const frozenLock = waitForMessage(bot, /This holding is frozen/u);
    bot.chat("/lock");
    await frozenLock;
    await rcon.command(
      `lp user ${bot.username} permission unset thestorm.towns.bypass`,
    );
    await reconcile(rcon);
    expect(await rcon.command("execute if block 65 69 -183 air")).toContain(
      "Test passed",
    );
    const listing = waitForMessage(
      bot,
      /Recovered shop: market-01.*[\da-f-]{36}/u,
    );
    bot.chat("/mail");
    const [message] = await listing;
    const id = /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/u.exec(message)?.[0];
    if (id === undefined) throw new Error(`Recovery id missing: ${message}`);
    bot.chat(`/mail claim ${id} packed`);
    await waitUntil("packed chest delivered", () =>
      bot.inventory
        .items()
        .some(
          (item) =>
            item.name === "chest" &&
            JSON.stringify(item).includes("Packed shop:"),
        ),
    );
    const exclusive = waitForMessage(bot, /You already chose packed/u);
    bot.chat(`/mail claim ${id} materials`);
    await exclusive;
    const token = bot.inventory
      .items()
      .find(
        (item) =>
          item.name === "chest" &&
          JSON.stringify(item).includes("Packed shop:"),
      );
    if (token === undefined) throw new Error("Packed chest missing");
    await bot.equip(token, "hand");
    await rcon.command("forceload add 296 296 315 315");
    await rcon.command("fill 296 119 296 315 119 315 stone");
    await rcon.command("fill 300 120 300 311 147 311 air");
    await rcon.command(`minecraft:tp ${bot.username} 300.5 120 298.5`);
    await waitUntil(
      "placement arrival",
      () => bot.entity.position.distanceTo(new Vec3(300.5, 120, 298.5)) < 0.3,
    );
    await waitUntil(
      "destination chunk received",
      () => bot.blockAt(new Vec3(300, 119, 300))?.name === "stone",
    );
    const anchor = bot.blockAt(new Vec3(300, 119, 300));
    if (anchor === null) throw new Error("Destination anchor missing");
    const preview = waitForMessage(bot, /Preview ready/u);
    await bot.activateBlock(anchor, new Vec3(0, 1, 0));
    await preview;
    const placed = waitForMessage(bot, /Your shop has been unpacked/u);
    bot.chat("/plot confirm");
    await placed;
    const stock = await rcon.command("data get block 301 120 301 Items");
    expect(stock).toContain("minecraft:diamond");
    expect(stock).toContain("7");
    expect(
      await rcon.command("execute if block 302 120 301 oak_planks"),
    ).toContain("Test passed");
    expect(
      await rcon.command(
        "execute if entity @e[type=armor_stand,x=303,y=120,z=302,distance=..2]",
      ),
    ).toContain("Test passed");
    expect(await rcon.command(`plotfixture check ${bot.username}`)).toContain(
      "PLOT_FIXTURE CHECKED",
    );
    await tradeAtRestoredShop(secondBot, rcon);
    const rejected = waitForMessage(bot, /already used|archive is retained/u);
    await bot.activateBlock(anchor, new Vec3(0, 1, 0));
    await rejected;
    await recoverMaterials(bot, rcon, id);
  });
});
