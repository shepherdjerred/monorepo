import { randomBytes } from "node:crypto";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { describe, expect } from "vitest";
import { z } from "zod";
import { test } from "./fixtures.ts";
import { disconnectBot, waitUntil } from "./harness/bot.ts";
import { setRwfDenied } from "./harness/fake-brain.ts";
import {
  expectSampleCadence,
  expectCredits,
  lookAround,
  readRecording,
} from "./harness/rwfbots.ts";
import { serverLogs } from "#e2e/harness/external/files.ts";
import type { ServerInfo } from "./harness/paper/server-info.ts";
import {
  arrives,
  box,
  connect,
  connectAll,
  coords,
  dimension,
  disconnectAll,
  enemy,
  health,
  type Human,
  human,
  inRwf,
  inView,
  join,
  joinRecovered,
  lobby,
  lobbyDimension,
  numberAfter,
  playTogether,
  standsIn,
  type Team,
  teamOf,
  teleport,
  yard,
} from "./harness/rwf-humans.ts";
import {
  eventually,
  type MatchRow,
  rowOf,
  settledMatch,
  sorted,
  status,
  transcript,
  type Transcript,
  waitForLobby,
} from "./harness/rwf-match.ts";
import { stormDataFile } from "./harness/storm-data.ts";
import type { RconClient } from "#e2e/harness/rcon.ts";
import { newcomerSpawn } from "./harness/spawn.ts";

/**
 * Red Warfare Search and Destroy on the real server, humans only (rwfbots is
 * off): two mineflayer players join, the countdown fires, the match goes live
 * with kits and the attack-speed modifier, the rules' damage and hit window
 * replace the server's, hunger never drops, a fuse arms the enemy bomb, the
 * owners either die to it or defuse it, the winner is paid through the outbox,
 * a pseudonymous recording is written and everyone's belongings come back.
 *
 * The pinned rules run as shipped: arming alone takes nine seconds of clicks
 * and the fuse burns for sixty, so the detonation case waits the real minute.
 */

/** Every boss bar and title a player is shown, as plain text, in order. */
type Screen = { bars: string[]; titles: string[] };

function screen(bot: Bot): Screen {
  const seen: Screen = { bars: [], titles: [] };
  const bar = (shown: { title: { toString: () => string } }) => {
    seen.bars.push(shown.title.toString());
  };
  bot.on("bossBarCreated", bar);
  bot.on("bossBarUpdated", bar);
  // The title arrives as a chat component, not plain text, on this protocol.
  bot.on("title", (text: unknown) => {
    seen.titles.push(JSON.stringify(text));
  });
  return seen;
}

// Trooper's Sharpness I iron sword on full iron: (6 + 1.25) x (1 - 15/25).
const trooperHit = 2.9;
// CombatRules.ATTACK_SPEED_MODIFIER: added so the 1.9 cooldown never applies.
const attackSpeedModifierValue = 200;
/** A player who never turns their head in a live match loses this many credits. */
const afkPenalty = 2;

function count(bot: Bot, item: string): number {
  return bot.inventory
    .items()
    .filter((stack) => stack.name === item)
    .reduce((total, stack) => total + stack.count, 0);
}

function hotbar(bot: Bot, slot: number): string | undefined {
  // Hotbar slots are 36-44 in the player inventory window.
  return bot.inventory.slots[36 + slot]?.name;
}

function armor(bot: Bot): (string | undefined)[] {
  return [5, 6, 7, 8].map((slot) => bot.inventory.slots[slot]?.name);
}

// ---- RCON ----------------------------------------------------------------

const EntityPosSchema = z.string().transform((text, context) => {
  const match = /\[(?<x>-?[\d.]+)d, (?<y>-?[\d.]+)d, (?<z>-?[\d.]+)d\]$/u.exec(
    text.trim(),
  );
  if (match?.groups === undefined) {
    context.addIssue({ code: "custom", message: `no position in ${text}` });
    return z.NEVER;
  }
  return new Vec3(
    Number(match.groups["x"]),
    Number(match.groups["y"]),
    Number(match.groups["z"]),
  );
});

/**
 * The armed bomb is primed TNT floating on its site: one entity, within a
 * block of the TNT block's centre, and still there a moment later.
 */
async function expectPrimedOnSite(rcon: RconClient, site: Vec3): Promise<void> {
  const center = site.offset(0.5, 0.5, 0.5);
  expect(
    await inRwf(rcon, "execute if entity @e[type=minecraft:tnt]"),
  ).toContain("Count: 1");
  expect(
    await inRwf(rcon, `execute if block ${coords(site)} minecraft:air`),
  ).toContain("Test passed");
  for (const _ of [0, 1]) {
    await Bun.sleep(1000);
    const at = EntityPosSchema.parse(
      await inRwf(rcon, "data get entity @e[type=minecraft:tnt,limit=1] Pos"),
    );
    expect(at.distanceTo(center)).toBeLessThan(1);
  }
}

/**
 * The value of the match's attack-speed modifier on the player, or undefined
 * when they do not carry it. The attribute's total also moves with the held
 * weapon, so the modifier itself is what is read.
 */
async function attackSpeedModifier(
  rcon: RconClient,
  bot: Bot,
): Promise<number | undefined> {
  const reply = await rcon.command(
    `attribute ${bot.username} minecraft:attack_speed modifier value get thestorm:rwf_attack_speed`,
  );
  const value = /is (?<value>-?[\d.]+)$/u.exec(reply.trim())?.groups?.["value"];
  if (value !== undefined) {
    return Number(value);
  }
  if (!reply.includes("thestorm:rwf_attack_speed")) {
    throw new Error(`unexpected attribute reply: ${reply}`);
  }
  return undefined;
}

// ---- players --------------------------------------------------------------

/** Something to come back to: three diamonds the match must snapshot and restore. */
async function giveDiamonds(rcon: RconClient, bot: Bot): Promise<void> {
  await rcon.command(`give ${bot.username} minecraft:diamond 3`);
  await waitUntil(
    `${bot.username} holds diamonds`,
    () => count(bot, "diamond") === 3,
  );
}

/** Both join and the match goes live; returns their teams, which differ. */
async function startMatch(
  rcon: RconClient,
  a: Human,
  b: Human,
): Promise<[Team, Team]> {
  await giveDiamonds(rcon, a.bot);
  await giveDiamonds(rcon, b.bot);
  await join(a);
  await join(b);
  await a.log.until(/The game has begun!/u, 30_000);
  await b.log.until(/The game has begun!/u, 30_000);
  const teams = await Promise.all([teamOf(a.log), teamOf(b.log)]);
  expect(teams[0]).not.toBe(teams[1]);
  await lookAround(rcon, a.bot);
  await lookAround(rcon, b.bot);
  return teams;
}

async function returnPoint(bot: Bot): Promise<Vec3> {
  // Starter kit delivery and the newcomer teleport both finish after login.
  // Wait for both before the match snapshots the player's life outside SnD.
  await waitUntil(`${bot.username} arrives with the starter kit`, () => {
    const position = bot.entity.position;
    return (
      position.x === newcomerSpawn.x &&
      position.z === newcomerSpawn.z &&
      count(bot, "iron_sword") === 1
    );
  });
  return bot.entity.position.clone();
}

/** Back where they stood, with what they held, and nothing of the match. */
function expectRestored(bot: Bot, home: Vec3): void {
  expect(count(bot, "diamond")).toBe(3);
  expect(count(bot, "blaze_powder")).toBe(0);
  expect(count(bot, "iron_sword")).toBe(1);
  expect(armor(bot)).toEqual([undefined, undefined, undefined, undefined]);
  expect(bot.entity.position.distanceTo(home)).toBeLessThan(1);
}

async function waitRestored(bot: Bot, home: Vec3): Promise<void> {
  await waitUntil(
    `${bot.username} gets their belongings back`,
    () =>
      count(bot, "diamond") === 3 &&
      count(bot, "blaze_powder") === 0 &&
      bot.entity.position.distanceTo(home) < 1,
    20_000,
  );
  expectRestored(bot, home);
}

/** Trooper by default: the fuse locked in slot 0, the sword next to it, golden apples, full iron. */
async function expectKitted(rcon: RconClient, bot: Bot): Promise<void> {
  await waitUntil(
    `${bot.username} is kitted`,
    () => hotbar(bot, 0) === "blaze_powder",
  );
  expect(hotbar(bot, 1)).toBe("iron_sword");
  expect(hotbar(bot, 2)).toBe("golden_apple");
  expect(armor(bot)).toEqual([
    "iron_helmet",
    "iron_chestplate",
    "iron_leggings",
    "iron_boots",
  ]);
  expect(await attackSpeedModifier(rcon, bot)).toBe(attackSpeedModifierValue);
}

/**
 * The rules' damage and hit window replace the server's: a sword swing lands
 * exactly 2.9, an immediate second swing is blocked, a third after half the
 * no-damage window lands in full. Regeneration is paused to read exact values.
 */
async function duel(
  rcon: RconClient,
  attacker: Bot,
  victim: Bot,
): Promise<void> {
  await inRwf(rcon, "gamerule minecraft:natural_health_regeneration false");
  try {
    await teleport(rcon, attacker, yard.duel[0]);
    await teleport(rcon, victim, yard.duel[1]);
    await waitUntil(
      "the attacker sees the victim",
      () => inView(attacker, victim) !== undefined,
    );
    attacker.setQuickBarSlot(1);
    await waitUntil(
      "the sword is in hand",
      () => attacker.heldItem?.name === "iron_sword",
    );
    const target = inView(attacker, victim);
    if (target === undefined) {
      throw new Error("the victim entity vanished");
    }
    expect(await health(rcon, victim)).toBe(20);
    attacker.attack(target);
    await Bun.sleep(100);
    attacker.attack(target);
    await Bun.sleep(300);
    expect(await health(rcon, victim)).toBeCloseTo(20 - trooperHit, 1);
    await Bun.sleep(400);
    attacker.attack(target);
    await Bun.sleep(300);
    expect(await health(rcon, victim)).toBeCloseTo(20 - 2 * trooperHit, 1);
  } finally {
    await inRwf(rcon, "gamerule minecraft:natural_health_regeneration true");
  }
}

/**
 * Hunger never drops, even under the Hunger effect: saturation drains as in
 * vanilla, the food level change is refused.
 */
async function expectHungerHeld(rcon: RconClient, bot: Bot): Promise<void> {
  await rcon.command(
    `effect give ${bot.username} minecraft:hunger 15 255 true`,
  );
  await waitUntil("saturation drains", () => bot.foodSaturation <= 0, 12_000);
  await Bun.sleep(1500);
  expect(bot.food).toBe(20);
  await rcon.command(`effect clear ${bot.username} minecraft:hunger`);
}

/** Repeats `act` every 300 ms (inside the 750 ms click gap) until `pattern` is announced. */
async function clickUntil(
  log: Transcript,
  pattern: RegExp,
  act: () => Promise<void>,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!log.has(pattern)) {
    if (Date.now() > deadline) {
      throw new Error(
        `never saw ${pattern.toString()} after clicking; saw:\n${log.lines.join("\n")}`,
      );
    }
    await act();
    await Bun.sleep(300);
  }
}

async function holdFuse(bot: Bot, lookAt: Vec3): Promise<void> {
  bot.setQuickBarSlot(0);
  await waitUntil(
    "the fuse is in hand",
    () => bot.heldItem?.name === "blaze_powder",
  );
  await bot.lookAt(lookAt, true);
}

/** The attacker stands beside the enemy bomb and clicks it with the fuse until it arms. */
async function armBomb(
  rcon: RconClient,
  { bot, log }: Human,
  owner: Team,
): Promise<void> {
  const site = yard.bombs[owner];
  await teleport(rcon, bot, yard.beside[owner].attacker);
  await waitUntil(
    "the TNT block is in view",
    () => bot.blockAt(site)?.name === "tnt",
  );
  await holdFuse(bot, site.offset(0.5, 0.5, 0.5));
  await clickUntil(
    log,
    new RegExp(`${enemy(owner)} Team just armed ${owner} Team's bomb!`, "u"),
    async () => {
      const block = bot.blockAt(site);
      if (block?.name === "tnt") {
        await bot.activateBlock(block);
      }
    },
    20_000,
  );
}

/** An owner clicks the primed TNT with the fuse until the bomb is defused. */
async function defuseBomb(
  rcon: RconClient,
  { bot, log }: Human,
  team: Team,
): Promise<void> {
  const center = yard.bombs[team].offset(0.5, 0.5, 0.5);
  await teleport(rcon, bot, yard.beside[team].owner);
  const primed = () =>
    Object.values(bot.entities).find(
      (entity) =>
        entity.name === "tnt" && entity.position.distanceTo(center) < 1.5,
    );
  await waitUntil("the primed TNT is in view", () => primed() !== undefined);
  await holdFuse(bot, center);
  await clickUntil(
    log,
    new RegExp(`${team} Team has just defused their bomb!`, "u"),
    async () => {
      const entity = primed();
      if (entity !== undefined) {
        await bot.activateEntity(entity);
      }
    },
    20_000,
  );
}

/** A member climbs the gold pedestal and clicks the nuke with the fuse until it arms. */
async function armNuke(
  rcon: RconClient,
  { bot, log }: Human,
  team: Team,
): Promise<void> {
  await teleport(rcon, bot, yard.besideNuke);
  await waitUntil(
    "the nuke is in view",
    () => bot.blockAt(yard.nuke)?.name === "tnt",
  );
  await holdFuse(bot, yard.nuke.offset(0.5, 0.5, 0.5));
  await clickUntil(
    log,
    new RegExp(`${team} Team just armed a nuke!`, "u"),
    async () => {
      const block = bot.blockAt(yard.nuke);
      if (block?.name === "tnt") {
        await bot.activateBlock(block);
      }
    },
    20_000,
  );
}

const AbsorptionSchema: z.ZodType<number> = numberAfter(
  /: (?<value>-?[\d.]+)f$/u,
  "absorption",
);

async function absorption(rcon: RconClient, bot: Bot): Promise<number> {
  return AbsorptionSchema.parse(
    await rcon.command(`data get entity ${bot.username} AbsorptionAmount`),
  );
}

/** The hotbar slot (0-8) holding `item`. */
function hotbarSlotOf(bot: Bot, item: string): number {
  const slot = [0, 1, 2, 3, 4, 5, 6, 7, 8].find(
    (index) => hotbar(bot, index) === item,
  );
  if (slot === undefined) {
    throw new Error(`${bot.username} has no ${item} in the hotbar`);
  }
  return slot;
}

/** Holds `item` from the hotbar. */
async function hold(bot: Bot, item: string): Promise<void> {
  bot.setQuickBarSlot(hotbarSlotOf(bot, item));
  await waitUntil(`${item} in hand`, () => bot.heldItem?.name === item);
}

/** One right click into the air with what is in hand. */
function rightClick(bot: Bot): void {
  bot.activateItem();
  bot.deactivateItem();
}

/** How often the server log says the yard was found damaged and pasted again. */
function pastes(logs: string): number {
  return (
    logs.split("training-yard differs from its schematic; pasting it").length -
    1
  );
}

// ---- the database and recordings --------------------------------------------

/** The recording is a non-empty gzip whose rows name the match and nobody else. */
async function expectRecording(
  server: ServerInfo,
  outDir: string,
  match: MatchRow,
  names: string[],
) {
  if (match.recording_file === null) {
    throw new Error("the match has no recording file");
  }
  expect(match.recording_file).toMatch(
    new RegExp(
      String.raw`^rwf-recordings/\d{4}/\d{2}/\d{2}/${match.id}\.rwfrec\.gz$`,
      "u",
    ),
  );
  const file = await stormDataFile(server, match.recording_file, outDir);
  if (file === undefined) {
    throw new Error(`${match.recording_file} is missing on the server`);
  }
  const bytes = new Uint8Array(await Bun.file(file).arrayBuffer());
  expect(bytes.length).toBeGreaterThan(0);
  expect(bytes.length).toBe(match.recording_bytes);
  expect([bytes[0], bytes[1]]).toEqual([0x1f, 0x8b]);
  const text = new TextDecoder().decode(Bun.gunzipSync(bytes));
  expect(text).toContain(match.id);
  for (const name of names) {
    expect(text).not.toContain(name);
  }
  expect(match.dropped_frames).toBe(0);
  // Version 2: each human's frames come with an input row every tick.
  const recording = readRecording(
    text.split("\n").filter((line) => line !== ""),
  );
  expect(
    [...recording.roster.values()].filter((entry) => !entry.bot),
  ).toHaveLength(names.length);
  expectSampleCadence(recording);
  expect(recording.events).toContainEqual([
    "capabilities",
    "match",
    "hits,player-actions,server-input-v1",
  ]);
  return recording;
}

/** The outbox paid the win and the loss, and the recording was written. */
async function expectPaidWin(
  server: ServerInfo,
  matchId: string,
  { winner, loser, names }: { winner: Team; loser: Team; names: string[] },
): Promise<void> {
  const settled = await settledMatch(server, matchId);
  expect(settled.match.winner).toBe(winner.toUpperCase());
  expect(settled.match.humans).toBe(2);
  expect(settled.match.bots).toBe(0);
  expect(settled.match.map).toBe("training-yard");
  expect(settled.players).toHaveLength(2);
  expect(
    sorted(
      settled.players.map((row) => [
        row.team,
        row.kit,
        row.result,
        row.credits_owed,
        row.payout_status,
        row.credits_paid,
      ]),
    ),
  ).toEqual(
    sorted([
      [winner.toUpperCase(), "trooper", "WIN", 10, "PAID", 10],
      [loser.toUpperCase(), "trooper", "LOSE", 4, "PAID", 4],
    ]),
  );
  expect(
    settled.players.find((row) => row.team === loser.toUpperCase())?.deaths,
  ).toBe(1);
  const recording = await expectRecording(
    server,
    settled.outDir,
    settled.match,
    names,
  );
  for (const kind of ["player-swing", "player-interact"]) {
    const actions = recording.events.filter(([event]) => event === kind);
    expect(actions.length).toBeGreaterThan(0);
    expect(
      actions.every(
        ([, subject]) =>
          subject !== undefined && recording.roster.get(subject)?.bot === false,
      ),
    ).toBe(true);
  }
}

/**
 * The fuse burns down with its warnings, the bomb goes off, its owners die,
 * the other team wins and both are told their credits. Returns whether the
 * owner was seen spectating during the end screen; the window is short, so it
 * is observed here and asserted once the rest of the match has been checked.
 */
async function awaitDetonation(
  rcon: RconClient,
  { attacker, owner }: { attacker: Human; owner: Human },
  teamA: Team,
  teamB: Team,
): Promise<{ spectated: boolean }> {
  let died = false;
  owner.bot.once("death", () => {
    died = true;
  });
  await attacker.log.until(
    new RegExp(`30 seconds left until ${teamB} Team's bomb goes off!`, "u"),
    45_000,
  );
  await attacker.log.until(
    new RegExp(`${teamB} Team's bomb exploded!`, "u"),
    45_000,
  );
  // The explosion killed the owner, who should respawn at once as a spectator
  // (the client only learns game modes from respawns, so the server is asked).
  await waitUntil("the owner dies", () => died, 5000);
  let spectated = false;
  const deadline = Date.now() + 2500;
  while (!spectated && Date.now() < deadline) {
    const spectating = await rcon.command(
      `execute if entity @a[name=${owner.bot.username},gamemode=spectator]`,
    );
    spectated = spectating.includes("Test passed");
    await Bun.sleep(100);
  }
  await attacker.log.until(new RegExp(`${teamB} Team was defeated!`, "u"));
  await attacker.log.until(new RegExp(`${teamA} Team wins!`, "u"));
  await owner.log.until(new RegExp(`${teamA} Team wins!`, "u"));
  await attacker.log.until(/Given 10 credits/u);
  await owner.log.until(/Given 4 credits/u);
  return { spectated };
}

// ---- the matches ---------------------------------------------------------------

describe("Search and Destroy with humans only", () => {
  test(
    "a bomb armed with the fuse detonates, eliminates its owners and pays the winners",
    { timeout: 200_000 },
    async ({ bot, secondBot, rcon, server }) => {
      await waitForLobby(rcon);
      const a = human(bot);
      const b = human(secondBot);
      await giveDiamonds(rcon, bot);
      await giveDiamonds(rcon, secondBot);
      const home = await returnPoint(bot);
      const homeB = await returnPoint(secondBot);
      const shown = screen(bot);

      await join(a);
      await a.log.until(/Matches are recorded/u);
      // Emptied onto the lobby room's spawn pad: nothing but what the match gives.
      expect(count(bot, "diamond")).toBe(0);
      await waitUntil(
        "the lobby's spawn",
        () => bot.entity.position.distanceTo(lobby.spawn) < 1.5,
      );
      expect(await standsIn(rcon, bot, lobbyDimension, lobby.region)).toBe(
        true,
      );
      // The lobby is dressed: the rules, the match board, three vote podiums,
      // three leaderboards, the rotation and a name per each of the 51 kit
      // alcoves as text (60 displays altogether), and each kit's item.
      expect(
        await rcon.command(
          `execute in ${lobbyDimension} if entity @e[type=minecraft:text_display,${box(lobby.region)}]`,
        ),
      ).toContain("Count: 60");
      expect(
        await rcon.command(
          `execute in ${lobbyDimension} if entity @e[type=minecraft:item_display,${box(lobby.region)}]`,
        ),
      ).toContain("Count: 51");
      await a.log.until(/The game will begin in /u);
      await waitUntil("the countdown boss bar", () =>
        shown.bars.some((title) => /Match starts in \d+ seconds?/u.test(title)),
      );
      await join(b);
      await a.log.until(/The game has begun!/u, 30_000);
      await b.log.until(/The game has begun!/u, 30_000);
      // The start takes both from the lobby to the yard, under a title.
      await arrives(rcon, bot, dimension, yard.region);
      expect(await standsIn(rcon, secondBot, dimension, yard.region)).toBe(
        true,
      );
      await waitUntil("the start title", () =>
        shown.titles.some((title) => title.includes("Fight!")),
      );
      const [teamA, teamB] = await Promise.all([teamOf(a.log), teamOf(b.log)]);
      expect(teamA).not.toBe(teamB);
      await lookAround(rcon, bot);
      await lookAround(rcon, secondBot);

      const live = await status(rcon);
      expect(live.phase).toBe("Live");
      expect(live.map).toBe("training-yard");
      expect(live.humans).toBe(2);
      expect(live.bots).toBe(0);
      expect(live.roster).toBe("absent");
      await expectKitted(rcon, bot);
      await expectKitted(rcon, secondBot);

      await duel(rcon, bot, secondBot);

      // Nine seconds of fuse clicks arm the enemy bomb.
      await armBomb(rcon, a, teamB);
      await b.log.until(
        new RegExp(`${teamA} Team just armed ${teamB} Team's bomb!`, "u"),
      );
      await expectPrimedOnSite(rcon, yard.bombs[teamB]);

      await expectHungerHeld(rcon, secondBot);
      const { spectated } = await awaitDetonation(
        rcon,
        { attacker: a, owner: b },
        teamA,
        teamB,
      );

      // After the end screen everyone is restored and the modifier is gone.
      await waitRestored(bot, home);
      await waitRestored(secondBot, homeB);
      expect(await attackSpeedModifier(rcon, bot)).toBeUndefined();
      expect(await attackSpeedModifier(rcon, secondBot)).toBeUndefined();
      expect(
        await rcon.command(
          `execute if entity @a[name=${secondBot.username},gamemode=survival]`,
        ),
      ).toContain("Test passed");

      // The payout outbox paid through the economy in Red Warfare credits:
      // 10 for the win, 4 for the loss (no kill: the bomb's victim was last
      // hit long before it went off), and crystals untouched.
      await expectCredits(bot, 10);
      await expectCredits(secondBot, 4);
      await expectPaidWin(server, live.matchId, {
        winner: teamA,
        loser: teamB,
        names: [bot.username, secondBot.username],
      });
      // The bomb's victim watched the end screen from spectator mode.
      expect(spectated).toBe(true);
      await waitForLobby(rcon);
    },
  );

  test(
    "owners defuse their armed bomb, and leaving restores a player at once",
    { timeout: 120_000 },
    async ({ bot, secondBot, rcon, server }) => {
      await waitForLobby(rcon);
      const a = human(bot);
      const b = human(secondBot);
      const home = await returnPoint(bot);
      const homeB = await returnPoint(secondBot);
      const [teamA, teamB] = await startMatch(rcon, a, b);
      const live = await status(rcon);
      expect(live.phase).toBe("Live");

      await armBomb(rcon, a, teamB);
      await b.log.until(
        new RegExp(`${teamA} Team just armed ${teamB} Team's bomb!`, "u"),
      );
      await expectPrimedOnSite(rcon, yard.bombs[teamB]);
      await defuseBomb(rcon, b, teamB);
      await a.log.until(
        new RegExp(`${teamB} Team has just defused their bomb!`, "u"),
      );
      // The TNT block is back and the primed entity gone.
      await eventually("the TNT block returns", async () => {
        const result = await inRwf(
          rcon,
          `execute if block ${coords(yard.bombs[teamB])} minecraft:tnt`,
        );
        return result.includes("Test passed");
      });
      expect(
        await inRwf(rcon, "execute if entity @e[type=minecraft:tnt]"),
      ).toContain("Test failed");

      // Leaving a live match restores the leaver at once and hands the win to
      // the other team; a match this short pays nobody.
      bot.chat("/snd leave");
      await b.log.until(
        new RegExp(String.raw`${bot.username} left the match\.`, "u"),
      );
      await waitRestored(bot, home);
      expect(await attackSpeedModifier(rcon, bot)).toBeUndefined();
      await b.log.until(new RegExp(`${teamA} Team was defeated!`, "u"));
      await b.log.until(new RegExp(`${teamB} Team wins!`, "u"));
      await waitRestored(secondBot, homeB);
      expect(await attackSpeedModifier(rcon, secondBot)).toBeUndefined();
      expect(a.log.has(/Given \d+ credit/u)).toBe(false);
      expect(b.log.has(/Given \d+ credit/u)).toBe(false);
      await expectCredits(bot, 0);
      await expectCredits(secondBot, 0);

      const settled = await settledMatch(server, live.matchId);
      expect(settled.match.winner).toBe(teamB.toUpperCase());
      expect(settled.match.humans).toBe(2);
      expect(
        sorted(
          settled.players.map((row) => [
            row.team,
            row.result,
            row.credits_owed,
            row.payout_status,
            row.credits_paid,
          ]),
        ),
      ).toEqual(
        sorted([
          [teamA.toUpperCase(), "LEFT", 0, "NONE", 0],
          [teamB.toUpperCase(), "WIN", 0, "NONE", 0],
        ]),
      );
      await expectRecording(server, settled.outDir, settled.match, [
        bot.username,
        secondBot.username,
      ]);
      await waitForLobby(rcon);
    },
  );
});

/**
 * The milestone kit menu: four contiguous kit cards at the start of a double
 * chest, with credits and the free rotation on its control row.
 */
const kitMenu = {
  trooper: { slot: 0, icon: "iron_sword", name: "Trooper" },
  longbow: { slot: 1, icon: "bow", name: "Longbow" },
  shortbow: { slot: 2, icon: "bow", name: "Shortbow" },
  rewind: { slot: 3, icon: "clock", name: "Rewind" },
} as const;

/** The lobby's hotbar items: the kit selector last, the leave item beside it. */
const selectorSlot = 8;
const leaveSlot = 7;

/** Right-clicks the selector and picks `kit` in the chest that opens. */
async function pickFromMenu(
  { bot, log }: Human,
  kit: keyof typeof kitMenu,
): Promise<void> {
  const { slot, icon, name } = kitMenu[kit];
  bot.setQuickBarSlot(selectorSlot);
  await waitUntil(
    "the selector is in hand",
    () => bot.heldItem?.name === "nether_star",
  );
  const opened = new Promise<void>((resolve) => {
    bot.once("windowOpen", () => {
      resolve();
    });
  });
  bot.activateItem();
  await opened;
  const window = bot.currentWindow;
  if (window === null) {
    throw new Error("the kit menu did not open");
  }
  expect(window.inventoryStart).toBe(54);
  expect(
    window.slots.slice(0, 36).filter((item) => item !== null),
  ).toHaveLength(4);
  expect(
    Object.values(kitMenu).map((entry) => window.slots[entry.slot]?.name),
  ).toEqual(Object.values(kitMenu).map((entry) => entry.icon));
  expect(window.slots[48]?.name).toBe("emerald");
  expect(window.slots[50]?.name).toBe("clock");
  expect(window.slots[slot]?.name).toBe(icon);
  await bot.clickWindow(slot, 0, 0);
  await log.until(new RegExp(`Now using kit ${name}`, "u"));
}

describe("Choosing a kit from the lobby", () => {
  test(
    "the selector's menu picks Longbow, which the player carries once the match starts",
    { timeout: 120_000 },
    async ({ bot, secondBot, rcon }) => {
      await waitForLobby(rcon);
      const a = human(bot);
      const b = human(secondBot);
      await join(a);
      await waitUntil(
        "the lobby items",
        () =>
          hotbar(bot, selectorSlot) === "nether_star" &&
          hotbar(bot, leaveSlot) === "red_dye",
      );

      await pickFromMenu(a, "longbow");
      // Equipping empties the inventory; the lobby items come straight back.
      await waitUntil(
        "the Longbow kit with the selector kept",
        () =>
          hotbar(bot, 2) === "bow" &&
          hotbar(bot, selectorSlot) === "nether_star",
      );
      await waitUntil("the menu closed", () => bot.currentWindow === null);

      await join(b);
      await a.log.until(/The game has begun!/u, 30_000);
      await teamOf(a.log);
      // Longbow at the start: fuse, stone sword and bow in the hotbar; its one
      // arrow in the main inventory's first slot, as Red Warfare placed it.
      await waitUntil(
        "the Longbow loadout",
        () =>
          hotbar(bot, 0) === "blaze_powder" &&
          hotbar(bot, 2) === "bow" &&
          bot.inventory.slots[9]?.name === "arrow",
      );
      expect(hotbar(bot, 1)).toBe("stone_sword");
      expect(hotbar(bot, 3)).toBeUndefined();
      expect(bot.inventory.slots[9]?.name).toBe("arrow");
      expect(count(bot, "arrow")).toBe(1);
      expect(count(bot, "nether_star")).toBe(0);
      expect(count(bot, "red_dye")).toBe(0);
      // The armour, as the server holds it.
      for (const [slot, item] of [
        ["armor.head", "chainmail_helmet"],
        ["armor.chest", "iron_chestplate"],
        ["armor.legs", "iron_leggings"],
        ["armor.feet", "chainmail_boots"],
      ] as const) {
        expect(
          await rcon.command(
            `execute if items entity ${bot.username} ${slot} minecraft:${item}`,
          ),
          `${slot} ${item}; the client sees ${armor(bot).join(",")}`,
        ).toContain("Test passed");
      }

      // Leaving hands the other team the win and the lobby reopens.
      bot.chat("/snd leave");
      await b.log.until(/wins!/u);
      await waitForLobby(rcon);
    },
  );
});

describe("Search and Destroy without enough humans", () => {
  test(
    "a lone human's match ends at once unpaid with no bots, and a disconnect cancels the countdown",
    { timeout: 120_000 },
    async ({ rcon, server }) => {
      await waitForLobby(rcon);
      const username = `c_${randomBytes(4).toString("hex")}`;
      let online: Bot | undefined = await connect(server, username);
      try {
        const first = human(online);
        await giveDiamonds(rcon, online);
        const home = await returnPoint(online);
        await join(first);
        await first.log.until(/The game will begin in /u);
        // With rwfbots off nobody fills the other team: standings decide the
        // moment the match goes live, so the no-humans abort never gets a turn.
        await first.log.until(/The game has begun!/u, 30_000);
        const team = await teamOf(first.log);
        await first.log.until(
          new RegExp(`${enemy(team)} Team was defeated!`, "u"),
        );
        await first.log.until(new RegExp(`${team} Team wins!`, "u"));
        const ended = await status(rcon);
        expect(ended.phase).toBe("Ended");
        expect(ended.humans).toBe(1);
        expect(ended.bots).toBe(0);
        expect(ended.roster).toBe("absent");
        await waitRestored(online, home);
        expect(first.log.has(/Given \d+ credit/u)).toBe(false);
        await expectCredits(online, 0);
        const settled = await settledMatch(server, ended.matchId);
        expect(settled.match.winner).toBe(team.toUpperCase());
        expect(settled.match.humans).toBe(1);
        expect(settled.match.bots).toBe(0);
        expect(
          settled.players.map((row) => [
            row.result,
            row.credits_owed,
            row.payout_status,
          ]),
        ).toEqual([["WIN", 0, "NONE"]]);
        await waitForLobby(rcon);

        // The restore is confirmed from the saved player file: the same
        // connection joins again at once, with no reconnect.
        const second = first;
        second.log.lines.length = 0;
        expect(count(second.bot, "diamond")).toBe(3);
        await joinRecovered(second);
        await second.log.until(/The game will begin in /u);
        const counting = await status(rcon);
        expect(counting.phase).toBe("Countdown");
        // A disconnect during the countdown restores the player before the
        // server saves them, and the countdown stops for want of players.
        await disconnectBot(online);
        online = undefined;
        await eventually("the countdown to stop", async () => {
          const now = await status(rcon);
          return now.phase === "Lobby" && now.humans === 0;
        });
        online = await connect(server, username);
        const third = online;
        await waitUntil(
          "belongings restored on quit persisted",
          () => count(third, "diamond") === 3,
        );
        expectRestored(third, home);
        expect(await attackSpeedModifier(rcon, third)).toBeUndefined();
      } finally {
        if (online !== undefined) {
          await disconnectBot(online);
        }
      }
    },
  );
});

describe("Falling off the Search and Destroy map", () => {
  test(
    "a player knocked below the yard dies in the void and the knocker gets the kill",
    { timeout: 120_000 },
    async ({ bot, secondBot, rcon, server }) => {
      await waitForLobby(rcon);
      const b = human(secondBot);
      const [teamA, teamB] = await startMatch(rcon, human(bot), b);
      const live = await status(rcon);
      // B hits A, then A drops past the void line 8 blocks under the floor.
      await duel(rcon, secondBot, bot);
      const below = new Vec3(yard.duel[1].x, 50, yard.duel[1].z);
      await inRwf(rcon, `minecraft:tp ${bot.username} ${coords(below)}`);
      await b.log.until(new RegExp(`${teamB} Team wins!`, "u"));
      const settled = await settledMatch(server, live.matchId);
      const rows = settled.players.map((r) =>
        [r.team, r.kills, r.deaths].join(","),
      );
      const [loser, winner] = [teamA.toUpperCase(), teamB.toUpperCase()];
      expect(rows.sort()).toEqual([`${loser},0,1`, `${winner},1,0`].sort());
      await waitForLobby(rcon);
    },
  );
});

describe("Watching Search and Destroy", () => {
  test(
    "a watcher sees a match through every phase without counting, and leaving restores them",
    { timeout: 120_000 },
    async ({ bot, secondBot, rcon }) => {
      await waitForLobby(rcon);
      const watcher = human(bot);
      const player = human(secondBot);
      await giveDiamonds(rcon, bot);
      await giveDiamonds(rcon, secondBot);
      const home = await returnPoint(bot);
      const homeB = await returnPoint(secondBot);

      bot.chat("/snd spectate");
      await watcher.log.until(/You are watching Search and Destroy\./u);
      await waitUntil(
        "the watcher in spectator mode at the spectator point",
        () =>
          bot.game.gameMode === "spectator" &&
          bot.entity.position.distanceTo(yard.spectator) < 1.5,
      );
      expect(count(bot, "diamond")).toBe(0);
      expect(await attackSpeedModifier(rcon, bot)).toBeUndefined();
      expect(await rcon.command("snd admin status")).toContain("Watchers: 1");

      // A member may not watch; the watcher never counts as a human.
      await join(player);
      secondBot.chat("/snd spectate");
      await player.log.until(/leave it with \/snd leave before watching/u);
      await player.log.until(/The game has begun!/u, 30_000);
      const team = await teamOf(player.log);
      await player.log.until(new RegExp(`${team} Team wins!`, "u"));
      const ended = await status(rcon);
      expect(ended.humans).toBe(1);
      await waitRestored(secondBot, homeB);
      await waitForLobby(rcon);

      // The watcher stays through the end and the reset, at the spectator point.
      expect(bot.game.gameMode).toBe("spectator");
      expect(bot.entity.position.distanceTo(yard.spectator)).toBeLessThan(1.5);
      expect(await rcon.command("snd admin status")).toContain("Watchers: 1");

      bot.chat("/snd leave");
      await waitRestored(bot, home);
      await waitUntil(
        "the watcher back in survival",
        () => bot.game.gameMode === "survival",
      );
      expect(await rcon.command("snd admin status")).toContain("Watchers: 0");
    },
  );
});

describe("Leaving a Search and Destroy match and coming back", () => {
  test(
    "a player who left rejoins their team as a dead spectator, counts as a human again and keeps the leaver's pay",
    { timeout: 150_000 },
    async ({ rcon, server }) => {
      await waitForLobby(rcon);
      const names = ["r", "s", "u"].map(
        (prefix) => `${prefix}_${randomBytes(4).toString("hex")}`,
      );
      const humans = await connectAll(server, names);
      try {
        const teams = await playTogether(rcon, humans);
        const live = await status(rcon);
        expect([live.phase, live.humans]).toEqual(["Live", 3]);
        const pairTeam =
          teams.filter((team) => team === "Red").length === 2 ? "Red" : "Blue";
        const [leaver, mate] = humans.filter(
          (_, index) => teams[index] === pairTeam,
        );
        const lone = humans.find((_, index) => teams[index] !== pairTeam);
        if (leaver === undefined || mate === undefined || lone === undefined) {
          throw new Error("the teams did not split two against one");
        }

        leaver.bot.chat("/snd leave");
        await mate.log.until(
          new RegExp(`${leaver.bot.username} left the match`, "u"),
        );
        const gone = await status(rcon);
        expect(gone.humans).toBe(2);

        // A pending restore of what they left with delays the rejoin, never refuses it.
        leaver.bot.chat("/snd join");
        await leaver.log.until(
          new RegExp(
            `You rejoined ${pairTeam} Team as a spectator until the next match\\.`,
            "u",
          ),
          20_000,
        );
        const back = await status(rcon);
        expect([back.phase, back.humans]).toEqual(["Live", 3]);
        await waitUntil(
          "the rejoiner spectating",
          () => leaver.bot.game.gameMode === "spectator",
        );

        await rcon.command(`damage ${lone.bot.username} 999 out_of_world`);
        await mate.log.until(new RegExp(`${pairTeam} Team wins!`, "u"), 15_000);
        const settled = await settledMatch(server, live.matchId);
        const row = rowOf(settled, leaver.bot);
        expect([row?.team, row?.result, row?.credits_owed]).toEqual([
          pairTeam.toUpperCase(),
          "LEFT",
          0,
        ]);
        await waitForLobby(rcon);
      } finally {
        await disconnectAll(humans);
      }
    },
  );
});

describe("Healing in Search and Destroy", () => {
  test(
    "steak heals eight at once and is refused at full health, and a golden apple eats as vanilla",
    { timeout: 120_000 },
    async ({ bot, secondBot, rcon }) => {
      await waitForLobby(rcon);
      const a = human(bot);
      const b = human(secondBot);
      const home = await returnPoint(bot);
      const homeB = await returnPoint(secondBot);
      const [teamA, teamB] = await startMatch(rcon, a, b);
      await expectKitted(rcon, bot);
      // Regeneration is paused so every health change is the food's own.
      await inRwf(rcon, "gamerule minecraft:natural_health_regeneration false");
      try {
        await rcon.command(`give ${bot.username} minecraft:cooked_beef 2`);
        await waitUntil("the steak", () => count(bot, "cooked_beef") === 2);
        await hold(bot, "cooked_beef");
        expect(await health(rcon, bot)).toBe(20);
        rightClick(bot);
        await a.log.until(/You are too healthy to eat that\./u);
        expect(count(bot, "cooked_beef")).toBe(2);

        await rcon.command(`damage ${bot.username} 10 minecraft:out_of_world`);
        await eventually(
          "the damage",
          async () => (await health(rcon, bot)) === 10,
        );
        rightClick(bot);
        await eventually(
          "one steak to heal eight",
          async () => (await health(rcon, bot)) === 18,
          5000,
        );
        await waitUntil(
          "one steak eaten",
          () => count(bot, "cooked_beef") === 1,
        );

        await hold(bot, "golden_apple");
        expect(await absorption(rcon, bot)).toBe(0);
        await bot.consume();
        await waitUntil(
          "one golden apple eaten",
          () => count(bot, "golden_apple") === 2,
        );
        expect(await absorption(rcon, bot)).toBe(4);
      } finally {
        await inRwf(
          rcon,
          "gamerule minecraft:natural_health_regeneration true",
        );
      }

      bot.chat("/snd leave");
      await waitRestored(bot, home);
      expect(count(bot, "cooked_beef")).toBe(0);
      await b.log.until(new RegExp(`${teamA} Team was defeated!`, "u"));
      await b.log.until(new RegExp(`${teamB} Team wins!`, "u"));
      await waitRestored(secondBot, homeB);
      await waitForLobby(rcon);
    },
  );
});

describe("Repairing the Search and Destroy map", () => {
  test(
    "/snd admin repair verifies the yard and lobby and restores broken blocks",
    { timeout: 90_000 },
    async ({ bot, rcon, server }) => {
      await waitForLobby(rcon);
      const log = transcript(bot);
      const intact = /Map training-yard is intact\./u;
      const lobbyIntact = /The lobby is intact\./u;
      const bomb = coords(yard.bombs.Red);
      const floor = coords(yard.floor);
      await rcon.command(`op ${bot.username}`);
      try {
        const before = pastes(await serverLogs(server));
        bot.chat("/snd admin repair");
        await log.until(/Verifying the lobby and training-yard\.\.\./u);
        await log.until(intact, 30_000);
        await log.until(lobbyIntact, 30_000);
        expect(pastes(await serverLogs(server))).toBe(before);

        // An operator's edits: the red bomb broken, a floor block swapped.
        expect(
          await inRwf(rcon, `execute if block ${bomb} minecraft:tnt`),
        ).toContain("Test passed");
        expect(
          await inRwf(rcon, `execute if block ${floor} minecraft:air`),
        ).toContain("Test failed");
        await inRwf(rcon, `minecraft:setblock ${bomb} minecraft:air`);
        await inRwf(
          rcon,
          `minecraft:setblock ${floor} minecraft:diamond_block`,
        );
        expect(
          await inRwf(rcon, `execute if block ${bomb} minecraft:air`),
        ).toContain("Test passed");
        expect(
          await inRwf(
            rcon,
            `execute if block ${floor} minecraft:diamond_block`,
          ),
        ).toContain("Test passed");

        bot.chat("/snd admin repair");
        await eventually(
          "the second repair to finish",
          async () =>
            log.all(intact).length === 2 && log.all(lobbyIntact).length === 2,
          30_000,
        );
        expect(
          await inRwf(rcon, `execute if block ${bomb} minecraft:tnt`),
        ).toContain("Test passed");
        expect(
          await inRwf(
            rcon,
            `execute if block ${floor} minecraft:diamond_block`,
          ),
        ).toContain("Test failed");
        const logs = await serverLogs(server);
        expect(pastes(logs)).toBe(before + 1);
        expect(
          await inRwf(rcon, `execute if block ${floor} minecraft:air`),
        ).toContain("Test failed");
        const after = await status(rcon);
        expect([after.ready, after.phase]).toEqual([true, "Lobby"]);
      } finally {
        await rcon.command(`deop ${bot.username}`);
      }
    },
  );
});

describe("The Search and Destroy rollout flag", () => {
  test(
    "/snd join and /snd spectate are refused while the flag is off for the player",
    { timeout: 60_000 },
    async ({ bot, rcon, brain }) => {
      await waitForLobby(rcon);
      const log = transcript(bot);
      const closed = /Search and Destroy is not open to you yet\./u;
      await setRwfDenied(brain.port, [z.uuid().parse(bot.player.uuid)]);
      try {
        bot.chat("/snd join");
        await log.until(closed);
        bot.chat("/snd spectate");
        await eventually(
          "both refusals",
          async () => log.all(closed).length === 2,
        );
        const refused = await status(rcon);
        expect([refused.phase, refused.humans]).toEqual(["Lobby", 0]);
        expect(await rcon.command("snd admin status")).toContain("Watchers: 0");
        expect(log.has(/joined the match/u)).toBe(false);
      } finally {
        await setRwfDenied(brain.port, []);
      }

      // Once the flag opens for them, the same command admits them.
      bot.chat("/snd join");
      await log.until(new RegExp(`${bot.username} joined the match`, "u"));
      bot.chat("/snd leave");
      await waitForLobby(rcon);
    },
  );
});

/** Counts each player's deaths as their own client sees them. */
function deathCounter(humans: Human[]): Map<string, number> {
  const deaths = new Map<string, number>();
  for (const { bot: player } of humans) {
    deaths.set(player.username, 0);
    player.on("death", () => {
      deaths.set(player.username, (deaths.get(player.username) ?? 0) + 1);
    });
  }
  return deaths;
}

/**
 * Three humans split two against one; one of the pair arms the nuke, which
 * kills the lone enemy and spares the armer's mate. Returns the armer's name
 * and what each player earned.
 */
async function nukeMatch(
  rcon: RconClient,
  server: ServerInfo,
  humans: Human[],
): Promise<{ armer: string; earned: Map<string, number> }> {
  const deaths = deathCounter(humans);
  const teams = await playTogether(rcon, humans);
  const live = await status(rcon);
  expect([live.phase, live.humans]).toEqual(["Live", 3]);
  const pairTeam =
    teams.filter((team) => team === "Red").length === 2 ? "Red" : "Blue";
  const pair = humans.filter((_, index) => teams[index] === pairTeam);
  const [armer, mate] = pair;
  const lone = humans.find((_, index) => teams[index] !== pairTeam);
  if (armer === undefined || mate === undefined || pair.length !== 2) {
    throw new Error("the teams did not split two against one");
  }
  if (lone === undefined) {
    throw new Error("nobody stands alone");
  }
  await armNuke(rcon, armer, pairTeam);
  await lone.log.until(new RegExp(`${pairTeam} Team just armed a nuke!`, "u"));
  await armer.log.until(
    new RegExp(
      `${pairTeam} Team's nuke exploded! Everyone but them annihilated!`,
      "u",
    ),
    75_000,
  );
  await armer.log.until(
    new RegExp(`${enemy(pairTeam)} Team was defeated!`, "u"),
  );
  await armer.log.until(new RegExp(`${pairTeam} Team wins!`, "u"));
  const settled = await settledMatch(server, live.matchId);
  expect(settled.match.winner).toBe(pairTeam.toUpperCase());
  const earned = new Map<string, number>();
  for (const one of humans) {
    const won = one !== lone;
    const row = rowOf(settled, one.bot);
    expect(
      [row?.result, row?.deaths, row?.credits_owed, row?.credits_paid],
      one.bot.username,
    ).toEqual(won ? ["WIN", 0, 10, 10] : ["LOSE", 1, 4, 4]);
    earned.set(one.bot.username, won ? 10 : 4);
  }
  // Notices and domain settlement precede the native health packet that Mineflayer turns into
  // a death event. Require that actual event, retaining the exact spared/victim counts.
  await waitUntil(
    "the nuke victim receives its native death event",
    () => deaths.get(lone.bot.username) === 1,
    5000,
  );
  expect(humans.map(({ bot: player }) => deaths.get(player.username))).toEqual(
    humans.map((one) => (one === lone ? 1 : 0)),
  );
  await waitForLobby(rcon);
  return { armer: armer.bot.username, earned };
}

function secondReward(
  won: boolean,
  afk: boolean,
  before: number,
): {
  result: string;
  owed: number;
  paid: number;
  told: string;
} {
  const pay = won ? 10 : 4;
  const outcome = won ? "WIN" : "LOSE";
  const paid = afk ? -Math.min(afkPenalty, before) : pay;
  return {
    result: afk ? "AFK" : outcome,
    owed: afk ? -afkPenalty : pay,
    paid,
    told: afk
      ? `you earned nothing and ${(-paid).toString()} credits were taken`
      : `Given ${pay.toString()} credits`,
  };
}

/**
 * A second paid match the same day, no daily cap: past the minimum length
 * the armer's foes die to void damage (`/kill` is a suicide, which forfeits
 * and clears AFK). All are paid in full but `idle`, who never turns: AFK,
 * they earn nothing and lose up to two credits, never more than they hold. */
async function secondPaidMatch(
  rcon: RconClient,
  server: ServerInfo,
  humans: Human[],
  first: { armer: string; earned: Map<string, number>; idle: Human },
): Promise<void> {
  const teams = await playTogether(rcon, humans, [first.idle]);
  const begun = Date.now();
  const live = await status(rcon);
  expect([live.phase, live.humans]).toEqual(["Live", 3]);
  const armerIndex = humans.findIndex(
    ({ bot: one }) => one.username === first.armer,
  );
  const winners = teams[armerIndex];
  const announcer = humans[armerIndex];
  if (winners === undefined || announcer === undefined) {
    throw new Error("the armer is not in the second match");
  }
  await Bun.sleep(Math.max(0, 62_000 - (Date.now() - begun)));
  for (const [index, { bot: player }] of humans.entries()) {
    if (teams[index] !== winners) {
      await rcon.command(`damage ${player.username} 999 out_of_world`);
    }
  }
  await announcer.log.until(new RegExp(`${winners} Team wins!`, "u"), 15_000);
  const settled = await settledMatch(server, live.matchId);
  for (const [index, one] of humans.entries()) {
    const before = first.earned.get(one.bot.username) ?? 0;
    // AFK: no pay, and never more taken than the player holds.
    const { result, owed, paid, told } = secondReward(
      teams[index] === winners,
      one === first.idle,
      before,
    );
    const row = rowOf(settled, one.bot);
    expect(
      [row?.result, row?.credits_owed, row?.payout_status, row?.credits_paid],
      one.bot.username,
    ).toEqual([result, owed, "PAID", paid]);
    await one.log.until(new RegExp(told, "u"), 20_000);
    first.earned.set(one.bot.username, before + paid);
  }
  await waitForLobby(rcon);
}

describe("The nuke and a second paid match", () => {
  test(
    "a nuke kills everyone off the arming team, a second match pays again with no cap, and an AFK player is charged",
    { timeout: 330_000 },
    async ({ rcon, server }) => {
      await waitForLobby(rcon);
      const names = ["n", "m", "o"].map(
        (prefix) => `${prefix}_${randomBytes(4).toString("hex")}`,
      );
      let humans = await connectAll(server, names);
      try {
        const first = await nukeMatch(rcon, server, humans);
        // Every restore is confirmed by the next login, as players do.
        await disconnectAll(humans);
        humans = [];
        humans = await connectAll(server, names);
        // The nuke's lone victim earned 4 credits. An operator takes 3, and
        // they idle through the second match: charged 2, they lose only the 1
        // they hold, never going below zero.
        const idle = humans.find(
          ({ bot: player }) => first.earned.get(player.username) === 4,
        );
        if (idle === undefined) {
          throw new Error("nobody lost the first match");
        }
        const taken = await rcon.command(
          `eco take ${idle.bot.username} 3 snd_credits`,
        );
        expect(taken).not.toMatch(/unknown|error/iu);
        first.earned.set(idle.bot.username, 1);
        await expectCredits(idle.bot, 1);
        await secondPaidMatch(rcon, server, humans, { ...first, idle });
        for (const { bot: player } of humans) {
          await expectCredits(player, first.earned.get(player.username) ?? 0);
        }
      } finally {
        await disconnectAll(humans);
      }
    },
  );
});
