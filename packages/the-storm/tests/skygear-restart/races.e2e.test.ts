import nodePath from "node:path";
import { setInterval } from "node:timers/promises";
import { docker } from "@shepherdjerred/mc-harness/providers/docker/docker-cli.ts";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { expect } from "vitest";
import { z } from "zod";
import { test } from "#e2e/fixtures.ts";
import {
  connectBot,
  disconnectBot,
  waitForMessage,
  waitUntil,
} from "#e2e/harness/bot.ts";
import { packageRoot } from "#e2e/harness/paths.ts";
import type { RconClient } from "#e2e/harness/rcon.ts";
import { feelVelocity, inSkylands, passes, startAgain } from "./support.ts";

const PointSchema = z
  .object({ x: z.number(), y: z.number(), z: z.number() })
  .transform(({ x, y, z: south }) => new Vec3(x, y, south));
const ConfigSchema = z.object({
  races: z.object({
    courses: z.array(
      z.object({
        name: z.string(),
        start: z.object({ board: PointSchema, launch: PointSchema }),
        rings: z.array(PointSchema),
      }),
    ),
  }),
});

async function firstCourse() {
  const file = nodePath.join(
    packageRoot,
    "server/owned/plugins/TheStorm/skyplay.json",
  );
  const config = ConfigSchema.parse(await Bun.file(file).json());
  const course = config.races.courses[0];
  if (course === undefined) throw new Error("There is no course");
  return course;
}

type Course = Awaited<ReturnType<typeof firstCourse>>;

/** Stands the player before the board of the course, carrying something they would miss. */
async function arrive(
  rcon: RconClient,
  bot: Bot,
  course: Course,
): Promise<Vec3> {
  const { board } = course.start;
  const at = board.offset(1.5, 0, 1.5);
  const column = `${String(Math.floor(board.x))} ${String(Math.floor(board.z))}`;
  await inSkylands(rcon, `forceload add ${column}`);
  await waitUntil(
    "the start is loaded",
    async () =>
      passes(
        rcon,
        `in minecraft:skylands if loaded ${String(Math.floor(board.x))} ${String(board.y)} ${String(Math.floor(board.z))}`,
      ),
    60_000,
  );
  await rcon.command(`minecraft:gamemode survival ${bot.username}`);
  await inSkylands(
    rcon,
    `minecraft:tp ${bot.username} ${String(at.x)} ${String(at.y)} ${String(at.z)}`,
  );
  await waitUntil(
    "the player stands at the start",
    () => bot.entity.position.distanceTo(at) < 1 && bot.entity.onGround,
    30_000,
  );
  return at;
}

const belongings = (bot: Bot) =>
  bot.inventory.slots
    .filter((item) => item !== null)
    .map((item) => `${String(item.count)} ${item.name}`)
    .toSorted();

/** Clicks the board and the course, and waits out the countdown. */
async function start(bot: Bot, course: Course): Promise<void> {
  let clicked = 0;
  await waitUntil(
    "the courses open",
    async () => {
      // A player who has just been moved may have to click again.
      if (bot.currentWindow === null && Date.now() - clicked > 2000) {
        clicked = Date.now();
        await bot.activateEntity(await boardAt(bot, course));
      }
      return bot.currentWindow !== null;
    },
    20_000,
  );
  const slot = bot.currentWindow?.slots.findIndex(
    (item) => item?.name === "elytra",
  );
  if (slot === undefined || slot < 0)
    throw new Error("The courses are missing");
  await bot.clickWindow(slot, 0, 0);
  await waitUntil(
    "the racer is launched",
    () => bot.entity.position.distanceTo(course.start.launch) < 3,
    15_000,
  );
  expect(belongings(bot)).toEqual(["1 elytra"]);
}

async function boardAt(bot: Bot, course: Course) {
  const find = () =>
    Object.values(bot.entities).find(
      (entity) =>
        entity.name === "interaction" &&
        entity.position.distanceTo(course.start.board) < 1,
    );
  await waitUntil("the board stands", () => find() !== undefined, 20_000);
  const board = find();
  if (board === undefined) throw new Error("The board is missing");
  return board;
}

/** One tick of the client's elytra flight with the look held at `look`. */
function glide(velocity: Vec3, look: Vec3): Vec3 {
  const flat = Math.hypot(look.x, look.z);
  const level = flat * flat;
  const speed = Math.hypot(velocity.x, velocity.z);
  const ahead = new Vec3(look.x / flat, 0, look.z / flat);
  const next = velocity.offset(0, 0.08 * (-1 + level * 0.75), 0);
  if (next.y < 0) {
    const carried = next.y * -0.1 * level;
    next.add(ahead.scaled(carried)).add(new Vec3(0, carried, 0));
  }
  if (look.y > 0) {
    const climbed = speed * look.y * 0.04;
    next.add(ahead.scaled(-climbed)).add(new Vec3(0, climbed * 3.2, 0));
  }
  next.x += (ahead.x * speed - next.x) * 0.1;
  next.z += (ahead.z * speed - next.z) * 0.1;
  return new Vec3(next.x * 0.99, next.y * 0.98, next.z * 0.99);
}

/** How close a racer who holds `look` comes to `ring`. */
function missBy(from: Vec3, velocity: Vec3, look: Vec3, ring: Vec3): number {
  const at = from.clone();
  let speed = velocity;
  let closest = at.distanceTo(ring);
  for (let tick = 0; tick < 120; tick++) {
    speed = glide(speed, look);
    at.add(speed);
    const left = at.distanceTo(ring);
    if (left > closest + 1) break;
    closest = Math.min(closest, left);
  }
  return closest;
}

/** The look that brings the racer to `ring`. */
function aim(from: Vec3, velocity: Vec3, ring: Vec3): Vec3 {
  const yaw = Math.atan2(ring.z - from.z, ring.x - from.x);
  const looks = Array.from({ length: 116 }, (_, step) => {
    const slope = ((step - 70) * Math.PI) / 180;
    return new Vec3(
      Math.cos(yaw) * Math.cos(slope),
      Math.sin(slope),
      Math.sin(yaw) * Math.cos(slope),
    );
  }).map((look) => ({ look, miss: missBy(from, velocity, look, ring) }));
  return looks.reduce((best, one) => (one.miss < best.miss ? one : best)).look;
}

/** Flies through the rings as a client does, thrown on by the server's own pushes. */
async function fly(bot: Bot, rings: readonly Vec3[]): Promise<void> {
  bot.physicsEnabled = false;
  const body = bot.entity;
  let next = 0;
  let closest = Number.POSITIVE_INFINITY;
  for await (const _ of setInterval(50)) {
    const ring = rings[next];
    if (ring === undefined) return;
    // Close to a ring, look at the one after it: that is where it throws the racer.
    const ahead = closest < 12 ? (rings[next + 1] ?? ring) : ring;
    const look = aim(body.position, body.velocity, ahead);
    body.velocity = glide(body.velocity, look);
    body.position.add(body.velocity);
    bot._client.write("position_look", {
      x: body.position.x,
      y: body.position.y,
      z: body.position.z,
      yaw: (Math.atan2(-look.x, look.z) * 180) / Math.PI,
      pitch: (-Math.asin(look.y) * 180) / Math.PI,
      flags: { onGround: false, hasHorizontalCollision: false },
    });
    const left = body.position.distanceTo(ring);
    const passed = closest < 8 && left > closest;
    closest = passed ? Number.POSITIVE_INFINITY : left;
    if (passed) next += 1;
  }
}

async function back(
  rcon: RconClient,
  bot: Bot,
  home: Vec3,
  had: string[],
): Promise<void> {
  await waitUntil(
    "the racer is back with their belongings",
    () =>
      bot.entity.position.distanceTo(home) < 1.5 &&
      JSON.stringify(belongings(bot)) === JSON.stringify(had),
    15_000,
  );
  bot.physicsEnabled = true;
  expect(
    await rcon.command(`data get entity ${bot.username} playerGameType`),
  ).toMatch(/0$/u);
}

test("a glider race times its racer and always gives their belongings back", async ({
  bot,
  rcon,
  server,
  onTestFinished,
}) => {
  const player = bot.username;
  feelVelocity(bot);
  const course = await firstCourse();
  await rcon.command(`minecraft:clear ${player}`);
  await rcon.command(`minecraft:give ${player} minecraft:diamond 7`);
  await rcon.command(
    `item replace entity ${player} armor.chest with minecraft:netherite_chestplate`,
  );
  const home = await arrive(rcon, bot, course);
  const carries = (item: string) => belongings(bot).includes(item);
  await waitUntil(
    "the player has belongings",
    () => carries("1 netherite_chestplate") && carries("7 diamond"),
  );
  const had = belongings(bot);

  // Flown to the end: a time in seconds, close to what the distance takes at this speed.
  await start(bot, course);
  const finished = waitForMessage(
    bot,
    /You flew the .* in (?<minutes>\d+):(?<seconds>[\d.]+)\./u,
    120_000,
  );
  await fly(bot, course.rings);
  const line = await finished;
  await back(rcon, bot, home, had);
  const time =
    Number(line.groups?.["minutes"]) * 60 + Number(line.groups?.["seconds"]);
  const length = course.rings
    .slice(1)
    .reduce(
      (total, ring, index) =>
        total + ring.distanceTo(course.rings[index] ?? ring),
      0,
    );
  // Between the 1.9 blocks a tick that a ring throws a racer at, and half of it.
  expect(time).toBeGreaterThan(length / 1.9 / 20);
  expect(time).toBeLessThan(length / 0.95 / 20);

  // Left, in the middle of it.
  await start(bot, course);
  await fly(bot, course.rings.slice(0, 1));
  bot.chat("/race leave");
  await back(rcon, bot, home, had);

  // Killed.
  await start(bot, course);
  await rcon.command(`minecraft:kill ${player}`);
  await back(rcon, bot, home, had);
  expect(
    await passes(
      rcon,
      'in minecraft:skylands if entity @e[type=minecraft:item,nbt={Item:{id:"minecraft:elytra"}}]',
    ),
  ).toBe(false);

  // Gone, and back again.
  await start(bot, course);
  await disconnectBot(bot);
  const second = await connectBot({
    host: server.host,
    port: server.gamePort,
    username: player,
  });
  onTestFinished(() => disconnectBot(second));
  await back(rcon, second, home, had);

  // The server dies in the middle of a race.
  await start(second, course);
  const again = await startAgain(server, rcon, player, async (containerId) => {
    await docker(["kill", containerId]);
  });
  onTestFinished(() => {
    again.rcon.close();
  });
  onTestFinished(() => disconnectBot(again.bot));
  await back(again.rcon, again.bot, home, had);

  // The best time outlived it.
  const opened = new Promise((resolve) => {
    again.bot.once("windowOpen", resolve);
  });
  again.bot.chat("/race");
  await opened;
  expect(JSON.stringify(again.bot.currentWindow?.slots)).toContain(
    "Your best time: ",
  );
}, 420_000);
