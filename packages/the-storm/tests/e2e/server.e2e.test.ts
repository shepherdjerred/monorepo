import { randomBytes } from "node:crypto";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { describe, expect } from "vitest";
import { z } from "zod";
import { test } from "./fixtures.ts";
import {
  connectBot,
  disconnectBot,
  waitForMessage,
  waitForTranslation,
  waitUntil,
} from "./harness/bot.ts";
import { setBrainMode } from "./harness/fake-brain.ts";
import { paper } from "@shepherdjerred/mc-harness/pins.ts";
import { botProtocol, botVersion } from "./harness/pins.ts";
import {
  ClearCountOutputSchema,
  DayTimelineOutputSchema,
  EntityPosOutputSchema,
  ExecuteTestOutputSchema,
  ListOutputSchema,
} from "./harness/rcon-output.ts";
import { serverLogs } from "#e2e/harness/external/files.ts";
import type { ServerInfo } from "#e2e/harness/paper/server-info.ts";

const TimelineArgsSchema = z.tuple([z.literal("minecraft:day"), z.bigint()]);
const ServerLinksSchema = z.object({
  links: z.array(
    z.object({ knownType: z.string().optional(), link: z.string() }),
  ),
});
const DiscordInvitesSchema = z.object({
  surfaces: z.object({
    "in-game": z.object({ url: z.url() }),
  }),
});

function blockArgs(block: Vec3): string {
  return `${block.x.toString()} ${block.y.toString()} ${block.z.toString()}`;
}

async function waitForNewcomers(server: ServerInfo, players: readonly Bot[]) {
  // Mineflayer can spawn before Essentials completes the first-join teleport.
  await waitUntil("newcomers placed and tracking chunks", async () => {
    const logs = await serverLogs(server);
    const lines = logs.split("\n");
    return players.every(
      (player) =>
        player.blockAt(player.entity.position.floored()) !== null &&
        lines.some(
          (line) =>
            line.includes(`player-teleport ${player.username} `) &&
            line.endsWith("cause=PLUGIN cancelled=false"),
        ),
    );
  });
}

describe("disposable Paper 26.3 server", () => {
  test("runs Paper 26.3 behind ViaVersion and answers RCON", async ({
    rcon,
    server,
  }) => {
    const list = ListOutputSchema.parse(await rcon.command("list"));
    expect(list.max).toBe(20);
    const logs = await serverLogs(server);
    const detected =
      /ViaVersion detected server version: (\d+\.\d+) \((\d+)\)/u.exec(logs);
    const bootedVersion = detected?.[1];
    const bootedProtocol = detected?.[2];
    if (bootedVersion === undefined || bootedProtocol === undefined) {
      throw new Error("ViaVersion did not report the booted Paper version");
    }
    // plugins.json is the pin. The deployed config extension still starts
    // Paper 26.2-129 until its image rolls forward and reads that file.
    const accepted = new Map<string, string>([
      [paper.version, paper.protocol.toString()],
      ["26.2", "776"],
    ]);
    expect(accepted.get(bootedVersion)).toBe(bootedProtocol);
    expect(logs).toContain(
      `Starting minecraft server version ${bootedVersion}`,
    );
  });

  test("an older-protocol bot joins through ViaBackwards", async ({
    bot,
    rcon,
    server,
  }) => {
    expect(bot.version).toBe(botVersion);
    expect(bot.protocolVersion).toBe(botProtocol);
    expect(botProtocol).toBeLessThan(paper.protocol);
    expect(bot.game.gameMode).toBe("survival");

    const list = ListOutputSchema.parse(await rcon.command("list"));
    expect(list.names).toContain(bot.username);

    await waitForNewcomers(server, [bot]);
    // Paper updates its position before the translated teleport reaches the bot.
    const pos = EntityPosOutputSchema.parse(
      await rcon.command(`data get entity ${bot.username} Pos`),
    );
    await expect
      .poll(() => bot.entity.position)
      .toMatchObject({
        x: expect.closeTo(pos.x, 1),
        y: expect.closeTo(pos.y, 1),
        z: expect.closeTo(pos.z, 1),
      });
  });

  test("a bot-issued command and RCON agree on the day timeline", async ({
    bot,
    rcon,
  }) => {
    await rcon.command(`op ${bot.username}`);
    await rcon.command("time set 1000");
    const fromRcon = DayTimelineOutputSchema.parse(
      await rcon.command("time query day"),
    );

    const reply = waitForTranslation(bot, "commands.time.query.timeline");
    // /time is the permission-gated staff command; use Bukkit's namespaced
    // vanilla command when this test checks vanilla translation output.
    bot.chat("/minecraft:time query day");
    const [, ticks] = TimelineArgsSchema.parse(await reply);
    const fromBot = Number(ticks);

    expect(fromRcon.ticks).toBeGreaterThanOrEqual(1000);
    expect(fromBot).toBeGreaterThanOrEqual(fromRcon.ticks);
    expect(fromBot - fromRcon.ticks).toBeLessThan(200);
    // The clock sync packet reaches the bot too.
    await waitUntil("bot clock update", () => bot.time.timeOfDay >= 1000);
  });

  test("an RCON /give lands in the bot inventory", async ({ bot, rcon }) => {
    const diamond = bot.registry.itemsByName["diamond"];
    if (diamond === undefined) {
      throw new Error("minecraft-data has no diamond item");
    }
    await rcon.command(`give ${bot.username} minecraft:diamond 5`);

    await waitUntil(
      "diamonds in inventory",
      () => bot.inventory.count(diamond.id, null) === 5,
    );
    const cleared = ClearCountOutputSchema.parse(
      await rcon.command(`clear ${bot.username} minecraft:diamond 0`),
    );
    expect(cleared).toEqual({ count: 5, player: bot.username });
  });
});

describe("server messages and links", () => {
  test("native and installed-plugin notices use the server frame", async ({
    bot,
    rcon,
  }) => {
    const notice = waitForMessage(
      bot,
      /^\[Server\]: Native presentation check$/u,
    );
    await rcon.command(
      `minecraft:tellraw ${bot.username} {"text":"Native presentation check"}`,
    );
    await notice;
    await rcon.command(`op ${bot.username}`);
    const pluginNotice = waitForMessage(bot, /^\[Server\]: .*LuckPerms/iu);
    bot.chat("/luckperms:luckperms info");
    await pluginNotice;
  });

  test("an observer sees one server frame on visible joins and quits", async ({
    bot,
    rcon,
    server,
  }) => {
    await waitForNewcomers(server, [bot]);
    const username = `style_${randomBytes(3).toString("hex")}`;
    // The observer's own first-join announcement can arrive after it spawns.
    const frame = (message: string) =>
      new RegExp(`^\\[Server\\]: (${username}) ${message}$`, "u");
    const firstJoined = waitForMessage(
      bot,
      frame("joined for the first time!"),
    );
    const visitor = await connectBot({
      host: server.host,
      port: server.gamePort,
      username,
    });
    try {
      const [, firstName] = await firstJoined;
      expect(firstName).toBe(username);
    } finally {
      const quit = waitForMessage(bot, frame("left the game"));
      await disconnectBot(visitor);
      const [, quitName] = await quit;
      expect(quitName).toBe(username);
    }

    await waitUntil("visitor removed from the server player list", async () => {
      const list = ListOutputSchema.parse(await rcon.command("list"));
      return !list.names.includes(username);
    });
    const rejoined = waitForMessage(bot, frame("joined the game"));
    const returning = await connectBot({
      host: server.host,
      port: server.gamePort,
      username,
    });
    try {
      const [, rejoinedName] = await rejoined;
      expect(rejoinedName).toBe(username);
    } finally {
      const quit = waitForMessage(bot, frame("left the game"));
      await disconnectBot(returning);
      const [, quitName] = await quit;
      expect(quitName).toBe(username);
    }
  });

  test("joining and /motd show clickable site and Discord links alongside server links", async ({
    server,
  }) => {
    const discordInvites = DiscordInvitesSchema.parse(
      await Bun.file(
        new URL("../../promotion/discord-invites.json", import.meta.url),
      ).json(),
    );
    const discordInvite = discordInvites.surfaces["in-game"].url;
    const siteLine = "[The Storm]: Site: https://ts-mc.net/";
    const discordLine = `[The Storm]: Discord: ${discordInvite}`;
    const arrival: string[] = [];
    const systemPackets: unknown[] = [];
    const linkPackets: unknown[] = [];
    const visitor = await connectBot({
      host: server.host,
      port: server.gamePort,
      username: `motd_${randomBytes(3).toString("hex")}`,
      onMessage: (line) => {
        arrival.push(line);
      },
      prepare: (client) => {
        client._client.on("packet", (data: unknown, meta: { name: string }) => {
          if (meta.name === "system_chat") {
            systemPackets.push(data);
          }
          if (meta.name === "server_links") {
            linkPackets.push(data);
          }
        });
      },
    });
    try {
      await waitUntil(
        "join MOTD and server links delivered",
        () =>
          arrival.includes(siteLine) &&
          arrival.includes(discordLine) &&
          linkPackets.length > 0,
        20_000,
      );
      const chatPayload = JSON.stringify(systemPackets);
      expect(chatPayload).toContain("open_url");
      expect(chatPayload).toContain("https://ts-mc.net/");
      expect(chatPayload).toContain(discordInvite);
      const linksPayload = JSON.stringify(linkPackets);
      expect(linksPayload).toContain("Website");
      expect(linksPayload).toContain("https://ts-mc.net/");
      expect(linksPayload).toContain("Discord");
      expect(linksPayload).toContain(discordInvite);

      const siteAgain = waitForMessage(
        visitor,
        /^\[The Storm\]: Site: https:\/\/ts-mc\.net\/$/u,
      );
      const discordAgain = waitForMessage(
        visitor,
        new RegExp(`^${RegExp.escape(discordLine)}$`, "u"),
      );
      visitor.chat("/motd");
      await Promise.all([siteAgain, discordAgain]);
    } finally {
      await disconnectBot(visitor);
    }
  });
});

describe("Java client surfaces", () => {
  test("Java client gets typed links, live tab details and the Settings shortcut", async ({
    rcon,
    server,
  }) => {
    const username = `client_${randomBytes(3).toString("hex")}`;
    const stats = `https://stats.ts-mc.net/player/${username}`;
    const liveMap = `https://livemap.ts-mc.net/?follow=${username}`;
    let links: z.infer<typeof ServerLinksSchema>["links"] = [];
    let tab = "";
    let shortcutRegistry = "";
    let dialogOpened = false;
    const player = await connectBot({
      host: server.host,
      port: server.gamePort,
      username,
      prepare: (client) => {
        client._client.on("packet", (data: unknown, meta: { name: string }) => {
          switch (meta.name) {
            case "server_links":
              links = ServerLinksSchema.parse(data).links;
              break;
            case "playerlist_header":
              tab = JSON.stringify(data);
              break;
            case "registry_data": {
              const registry = JSON.stringify(data);
              if (registry.includes("thestorm:shortcuts")) {
                shortcutRegistry = registry;
              }
              break;
            }
            case "show_dialog":
              dialogOpened = true;
              break;
          }
        });
      },
    });
    try {
      await waitUntil(
        "personalized server links and live tab details",
        () =>
          links.some(({ link }) => link === stats) &&
          /\d+\/20 online/u.test(tab),
      );
      expect(links).toEqual(
        expect.arrayContaining([
          { knownType: "bug_report", link: "https://ts-mc.net/forums/bugs/" },
          {
            knownType: "support",
            link: "https://docs.ts-mc.net/commands/help-and-tickets/",
          },
          {
            knownType: "community_guidelines",
            link: "https://ts-mc.net/forums/rules/",
          },
          {
            knownType: "announcements",
            link: "https://ts-mc.net/forums/news/",
          },
          { knownType: "feedback", link: "https://ts-mc.net/forums/feedback/" },
          { knownType: "status", link: "https://stats.ts-mc.net/server" },
          { link: stats },
          { link: liveMap },
        ]),
      );
      expect(tab).not.toContain("World: ");
      for (const command of [
        "settings",
        "help",
        "worlds",
        "quests",
        "skills",
      ]) {
        expect(shortcutRegistry).toContain(`/shortcuts open ${command}`);
      }

      await rcon.command(`dialog show ${username} thestorm:shortcuts`);
      await waitUntil("the shipped shortcuts dialog", () => dialogOpened);
      // The native run_command action sends the same command packet as chat.
      player.chat("/shortcuts open settings");
      await waitUntil(
        "Settings chest opened from the shortcut",
        () => player.currentWindow !== null,
      );
      expect(JSON.stringify(player.currentWindow?.title)).toContain("Settings");
    } finally {
      await disconnectBot(player);
    }
  });
  test("a disabled shortcut leaves the Settings command available", async ({
    brain,
    server,
  }) => {
    await setBrainMode(brain.port, "client-surfaces-disabled");
    try {
      let links = "";
      let tab = "";
      const player = await connectBot({
        host: server.host,
        port: server.gamePort,
        username: `no_ui_${randomBytes(3).toString("hex")}`,
        prepare: (client) => {
          client._client.on(
            "packet",
            (data: unknown, meta: { name: string }) => {
              if (meta.name === "server_links") links = JSON.stringify(data);
              if (meta.name === "playerlist_header") tab = JSON.stringify(data);
            },
          );
        },
      });
      try {
        const blocked = waitForMessage(
          player,
          /The shortcuts are unavailable right now/u,
        );
        player.chat("/shortcuts open settings");
        await blocked;
        expect(player.currentWindow).toBeNull();
        expect(links).toContain("https://ts-mc.net/");
        expect(links).not.toContain("My Stats");
        expect(tab).not.toContain("World: ");

        player.chat("/settings");
        await waitUntil(
          "Settings chest opened by its command",
          () => player.currentWindow !== null,
        );
        expect(JSON.stringify(player.currentWindow?.title)).toContain(
          "Settings",
        );
      } finally {
        await disconnectBot(player);
      }
    } finally {
      await setBrainMode(brain.port, "ok");
    }
  });
});

describe("multi-player flows", () => {
  test("two bots see each other's chat and a block break", async ({
    bot,
    secondBot,
    rcon,
    server,
  }) => {
    await waitForNewcomers(server, [bot, secondBot]);
    await rcon.command(`minecraft:tp ${bot.username} 400.5 -60 0.5`);
    await rcon.command(`minecraft:tp ${secondBot.username} 404.5 -60 0.5`);
    await waitUntil(
      "bots teleported",
      () =>
        bot.entity.position.distanceTo(new Vec3(400.5, -60, 0.5)) < 0.1 &&
        secondBot.entity.position.distanceTo(new Vec3(404.5, -60, 0.5)) < 0.1,
    );
    await waitUntil("both destination chunks", () =>
      [bot, secondBot].every(
        (player) => player.blockAt(player.entity.position.floored()) !== null,
      ),
    );
    await waitUntil(
      "bots see each other",
      () =>
        bot.players[secondBot.username]?.entity !== undefined &&
        secondBot.players[bot.username]?.entity !== undefined,
    );

    const heard = waitForMessage(secondBot, /^.*storm incoming.*$/u, 20_000);
    bot.chat("storm incoming");
    const [line] = await heard;
    expect(line).not.toMatch(/^\[Server\]/u);

    // Grief-style flow: the first bot breaks a block; the second observes it.
    const target = new Vec3(402, -60, 0);
    await rcon.command(`setblock ${blockArgs(target)} minecraft:dirt`);
    await waitUntil(
      "both bots see dirt",
      () =>
        bot.blockAt(target)?.name === "dirt" &&
        secondBot.blockAt(target)?.name === "dirt",
    );
    const block = bot.blockAt(target);
    if (block === null) {
      throw new Error("target block is not loaded for the first bot");
    }
    await bot.lookAt(target.offset(0.5, 0.5, 0.5), true);
    await bot.dig(block, true);

    await waitUntil(
      "second bot sees air",
      () => secondBot.blockAt(target)?.name === "air",
    );
    expect(
      ExecuteTestOutputSchema.parse(
        await rcon.command(
          `execute if block ${blockArgs(target)} minecraft:air`,
        ),
      ),
    ).toBe(true);
  });
});

const summoned = [
  "text_display",
  "block_display",
  "item_display",
  "interaction",
  "mannequin",
] as const;

describe("26.x features through ViaBackwards", () => {
  test("a bot receives display entities, mannequins, dialogs, and 26.2-only mobs and blocks", async ({
    bot,
    rcon,
  }) => {
    // Mineflayer's spawn event can precede the first chunk. Wait until the
    // client is tracked in its spawn chunk before creating entities for it.
    await waitUntil(
      "bot spawn chunk",
      () => bot.blockAt(bot.entity.position.floored()) !== null,
    );
    const dialogs: unknown[] = [];
    const entityPackets: string[] = [];
    bot._client.on("packet", (data: unknown, meta: { name: string }) => {
      if (meta.name === "show_dialog") {
        dialogs.push(data);
      }
      if (meta.name.includes("entity")) {
        entityPackets.push(meta.name);
      }
    });

    const summonReplies = [];
    for (const type of [...summoned, "sulfur_cube"]) {
      summonReplies.push(
        await rcon.command(
          `execute at ${bot.username} run minecraft:summon minecraft:${type} ~2 ~ ~`,
        ),
      );
    }
    const seen = () =>
      new Set(Object.values(bot.entities).map((entity) => entity.name));
    try {
      await waitUntil("summoned entities", () =>
        summoned.every((name) => seen().has(name)),
      );
    } catch (error) {
      throw new Error(
        `${String(error)}; client has ${[...seen()].join(", ")}; entity packets ${JSON.stringify(entityPackets)}; RCON replied ${summonReplies.join(" | ")}`,
        { cause: error },
      );
    }
    // sulfur_cube is new in 26.2; ViaBackwards maps it to a slime for 26.1 clients.
    await waitUntil("sulfur cube as slime", () => seen().has("slime"));

    await rcon.command(
      `dialog show ${bot.username} {type:"minecraft:notice",title:"The Storm"}`,
    );
    await waitUntil("dialog packet", () => dialogs.length > 0);
    expect(JSON.stringify(dialogs[0])).toContain("The Storm");

    // New 26.2 blocks are substituted with the nearest 26.1 block (sulfur -> sandstone).
    const block = bot.entity.position.floored().offset(-2, 0, 0);
    await rcon.command(`setblock ${blockArgs(block)} minecraft:sulfur`);
    await waitUntil(
      "sulfur as sandstone",
      () => bot.blockAt(block)?.name === "sandstone",
    );

    // Leave the shared world as we found it for later tests.
    await rcon.command("kill @e[type=!minecraft:player]");
    await rcon.command(`setblock ${blockArgs(block)} minecraft:air`);
  });
});
