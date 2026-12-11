import { expect } from "vitest";
import { z } from "zod";
import { test } from "./fixtures.ts";
import { waitUntil } from "./harness/bot.ts";
import { transcript } from "./harness/rwf-match.ts";

const catalog = z.object({
  pools: z.record(
    z.string(),
    z.object({
      plain: z.array(z.string()),
      playful: z.array(z.string()),
      throwback: z.array(z.string()),
    }),
  ),
});

async function templates(file: string, key: string) {
  const url = new URL(
    `../../server/owned/plugins/TheStorm/deaths/${file}.yml`,
    import.meta.url,
  );
  const { pools } = catalog.parse(Bun.YAML.parse(await Bun.file(url).text()));
  const pool = pools[key];
  if (!pool) throw new Error(`Missing death pool ${key}`);
  return Object.values(pool).flat();
}

test("survival broadcasts distinguish the lethal hit, a recent hit, and spam", async ({
  bot,
  secondBot,
  rcon,
}) => {
  const victim = bot.username;
  const screens: string[] = [];
  bot._client.on("death_combat_event", (packet: unknown) => {
    screens.push(JSON.stringify(packet));
  });
  const seen = transcript(secondBot);
  const deaths = () =>
    seen.lines.filter((line) => line.startsWith("[Deaths]: "));
  const tag = `dm_${victim}`;
  const archer = `@e[type=skeleton,tag=${tag},limit=1]`;
  const arrow = `@e[type=arrow,tag=${tag},limit=1]`;
  const at = `execute at ${victim} run`;
  const damage = async (amount: number, source: string) => {
    const result = await rcon.command(
      `${at} minecraft:damage ${victim} ${amount.toString()} minecraft:${source}`,
    );
    return result.includes("Applied");
  };
  let livesLost = 0;
  bot.on("death", () => {
    livesLost++;
  });
  await rcon.command(`minecraft:gamemode survival ${victim}`);
  // A dedicated platform in the wilderness keeps spawn protection and natural
  // hazards out of the four deaths. Stage the victim again after each respawn.
  const site = "execute in minecraft:overworld positioned 1220.0 220 1220.0";
  const difficulty = await rcon.command("minecraft:difficulty");
  const peaceful = /\bpeaceful\b/iu.test(difficulty);
  await rcon.command(`${site} run minecraft:forceload add ~ ~`);
  try {
    if (peaceful) await rcon.command("minecraft:difficulty normal");
    await waitUntil("test chunk loaded", async () => {
      const result = await rcon.command(`${site} if loaded ~ ~ ~`);
      return result.includes("Test passed");
    });
    await rcon.command(`${site} run minecraft:fill ~ ~-1 ~ ~6 ~-1 ~6 stone`);
    await rcon.command(
      `${site} run minecraft:summon skeleton ~4 ~ ~4 {NoAI:1b,Invulnerable:1b,PersistenceRequired:1b,Tags:["${tag}"]}`,
    );
    await rcon.command(
      `${site} run minecraft:summon arrow ~5 ~1 ~5 {NoGravity:1b,Tags:["${tag}"]}`,
    );
    const shot = `arrow by ${arrow} from ${archer}`;
    for (const [index, source] of [
      shot,
      "fall",
      "falling_anvil",
      "generic_kill",
    ].entries()) {
      await waitUntil("victim ready", () => bot.health > 0);
      await rcon.command(`${site} run minecraft:tp ${victim} ~1.5 ~ ~1.5`);
      await waitUntil(
        "victim on platform",
        () => Math.abs(bot.entity.position.x - 1221.5) < 0.2,
      );
      if (source === "fall") {
        await waitUntil("nonlethal skeleton shot landed", () =>
          damage(3, shot),
        );
      }
      await waitUntil(
        "lethal damage accepted",
        () => livesLost > index || damage(1000, source),
      );
      await waitUntil("victim received death", () => livesLost === index + 1);
      if (index < 3)
        await waitUntil(
          "observer received death",
          () => deaths().length === index + 1,
        );
    }
    // An ordered chat packet marks the end of the observer's transcript.
    await rcon.command(
      `minecraft:tellraw ${secondBot.username} "Death transcript complete"`,
    );
    await seen.until(/Death transcript complete/u);
    const lines = deaths();
    expect(lines).toHaveLength(3);
    const situations = [
      ["mobs", "mob.skeleton.arrow"],
      ["sequences", "sequence.shot.fall"],
      ["environment", "exact.falling_anvil"],
    ] as const;
    for (const [index, [file, key]] of situations.entries()) {
      const pool = await templates(file, key);
      expect(
        pool.map(
          (line) =>
            `[Deaths]: ${line.replaceAll("{player}", victim).replaceAll("{killer}", "Skeleton")}`,
        ),
      ).toContain(lines[index]);
    }
    // The protocol carries styled text as separate NBT strings. Even when no
    // broadcast goes out, the victim must receive the entire custom sentence.
    expect(screens).toHaveLength(4);
    const lastScreen = screens.at(-1) ?? "";
    expect(lastScreen).toContain(JSON.stringify(victim));
    const hidden = await templates("environment", "cause.kill");
    expect(
      hidden.some((line) =>
        line
          .split("{player}")
          .filter(Boolean)
          .every((piece) => lastScreen.includes(JSON.stringify(piece))),
      ),
    ).toBe(true);
  } finally {
    await rcon.command(`${site} run minecraft:kill @e[tag=${tag}]`);
    await rcon.command(`${site} run minecraft:forceload remove ~ ~`);
    if (peaceful) await rcon.command("minecraft:difficulty peaceful");
  }
});
